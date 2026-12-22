// ============================================================
// AI assistant — reply to an inbound WhatsApp message in Bot mode.
//
// Called from the WhatsApp webhook after the booking assistant and Flows
// have had their turn (a patient mid-booking or in a Flow menu is talking
// to those, not to the AI). Runs on the service-role client because a
// webhook has no user session, so EVERY query here filters by
// `account_id` explicitly — there is no RLS safety net.
//
// Order of checks, cheapest first:
//   1. ai_configs row active with a key (migration 029)
//   2. the chat is in Bot mode (061; NULL → auto_reply_enabled)
//   3. the account is under its replies-per-minute limit
//      (RATE_LIMITS.aiAutoReplyAccount), checked right before the model
//      is called, so taps answered without it don't count. There is no
//      cap per chat. Past the limit the chat is flagged for staff.
// Then the model answers from the business's facts (model.ts) and its
// actions (booking.ts): free times, booking, and the SENDER'S OWN
// appointments — look up, cancel, reschedule. The loop itself is in
// conversation.ts, shared with the dry-run test chat
// (/api/ai/test-chat), which uses prepareAssistant + contactTools below
// with `dryRun` so nothing is sent or saved.
//
// "Start new" in the inbox, or the customer sending /clear (/new,
// /restart, /reset) — conversations.ai_context_since, migration 071 —
// makes the model read only messages after that moment: a fresh
// conversation, with the thread itself and appointments left untouched.
//
// Security: the customer is always the webhook's contact. The appointment
// lookup is built for that contact id here; the model never chooses
// whose appointments it sees, and cancel/reschedule filter by
// account_id AND contact_id again in the update.
//
// If it can't answer, or anything fails, the chat is flagged for staff:
// assigned to the handoff agent and the agent notified. Nothing is sent
// to the customer (no "a member of our team will reply" holding message),
// and the mode is never switched automatically — only a person can
// switch between Bot and Human in the inbox, so the AI answers the
// customer's next message as usual.
//
// Never throws.
// ============================================================

import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import { SendMessageError, sendMessageToConversation } from "@/lib/whatsapp/send-message";
import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import { sendTypingIndicator } from "@/lib/whatsapp/meta-api";
import { fillTemplateParams, suggestTemplateValues } from "@/lib/whatsapp/template-autofill";
import { loadAutofillContext } from "@/lib/whatsapp/template-autofill-server";
import { templateVariables } from "@/lib/whatsapp/template-validators";
import type { MessageTemplate } from "@/types";
import { RATE_LIMITS, checkRateLimit } from "@/lib/rate-limit";
import { DOUBLE_BOOKED } from "@/lib/appointments/server";
import { parseClinicSettings } from "@/lib/clinic/settings";
import { parseVocabulary, resolveTerms } from "@/lib/vocabulary";
import { RESET_REPLY, buildSystemPrompt, effectiveMode, isResetCommand, readHistory, type ChatTurn, type HistoryRow } from "./model";
import { PROVIDERS, complete, isAiProvider, type AiProvider } from "./provider";
import {
  dayLabel,
  dayLabelMl,
  runTool,
  type AiDeps,
  type CustomerBookings,
  type OwnAppointment,
  type ToolCall,
  type ToolResult,
} from "./booking";
import { converse, type BookingDays } from "./conversation";
import { buttonsAsText, customerLang, expandTap, replyButtons, replyLang, type Lang } from "./buttons";
import { answerTap, askedForNote, nextStep, noteFrom, pickFromCall, type FlowContext, type FlowReply } from "./flow";
import { loadDeps } from "@/lib/booking/runner";
import { parseBookingConfig, type BookingConfig } from "@/lib/booking/settings";
import { withClinic } from "@/lib/booking/clinic";
import { addDays, candidateDays, isFree, localDay, timeLabel, zonedInstant } from "@/lib/booking/slots";
import type { ClinicSettings } from "@/lib/clinic/settings";

/** Past the account's reply limit, staff are told about a chat at most once in this time. */
const LIMIT_NOTICE = { limit: 1, windowMs: 10 * 60_000 };
/** How far back "my appointments" looks (missed and attended ones included). */
const OWN_HISTORY_DAYS = 30;
/** Days of the booking window written into the prompt's calendar. */
const MAX_CALENDAR_DAYS = 31;
/** Upcoming appointments written into the prompt. */
const MAX_UPCOMING = 10;

export interface AiInbound {
  accountId: string;
  conversationId: string;
  contactId: string;
  /** Empty for media-only messages. */
  text: string;
  /** The tapped button's or list row's id, when the message is a tap. */
  replyId?: string | null;
  /** Meta's id of the inbound message, for the "typing…" indicator. */
  metaMessageId?: string;
}

type Db = ReturnType<typeof supabaseAdmin>;

export async function dispatchInboundToAi(input: AiInbound): Promise<{ replied: boolean; handedOff: boolean }> {
  try {
    return await run(input);
  } catch (err) {
    console.error("[ai-chat] failed:", err);
    return { replied: false, handedOff: false };
  }
}

/** The account's assistant: provider settings and the system prompt for one contact. */
export interface PreparedAssistant {
  provider: AiProvider;
  model: string;
  /** Encrypted, as stored; decrypted only when calling the provider. */
  apiKey: string | null;
  baseUrl: string | null;
  autoReplyEnabled: boolean;
  maxReplies: number;
  handoffAgentId: string | null;
  system: string;
  bookingConfig: BookingConfig;
  customerName: string | null;
  /** The business's word for a doctor, in English. */
  staff: string;
}

/** Load the account's AI settings and build the prompt; null when the assistant is off or has no key. */
export async function prepareAssistant(db: Db, accountId: string, contactId: string | null): Promise<PreparedAssistant | null> {
  const { data: cfg } = await db
    .from("ai_configs")
    .select("provider, model, api_key, system_prompt, is_active, auto_reply_enabled, auto_reply_max_per_conversation, handoff_agent_id")
    .eq("account_id", accountId)
    .maybeSingle();
  if (!cfg?.is_active || !isAiProvider(cfg.provider)) return null;
  // Hosted providers need a key; a local Ollama server doesn't.
  if (!cfg.api_key && PROVIDERS[cfg.provider].needsKey) return null;
  // Separate read: before migration 065 the column doesn't exist, and a
  // failed select must not switch the assistant off.
  const { data: server } = await db.from("ai_configs").select("base_url").eq("account_id", accountId).maybeSingle();

  const facts = await clinicFacts(db, accountId, cfg.system_prompt as string | null);
  const bookingConfig = await aiBookingConfig(db, accountId, facts.clinic);
  let customerName: string | null = null;
  let upcoming: string[] = [];
  if (contactId) {
    const { data: contact } = await db.from("contacts").select("name").eq("id", contactId).eq("account_id", accountId).maybeSingle();
    customerName = (contact?.name as string | null)?.trim() || null;
    upcoming = await upcomingLines(db, accountId, contactId, bookingConfig.timezone);
  }
  const now = new Date();
  const todayIso = localDay(now, bookingConfig.timezone);
  const openDays = new Set(candidateDays(bookingConfig, now));
  const calendar = Array.from({ length: Math.min(bookingConfig.daysAhead, MAX_CALENDAR_DAYS) }, (_, i) => {
    const date = addDays(todayIso, i);
    return { date, weekday: dayLabel(date, bookingConfig.timezone).split(",")[0], open: openDays.has(date) };
  });
  const system = buildSystemPrompt({
    ...facts,
    // "Today" in the business's own zone: the server runs in UTC, and in
    // India the two disagree from midnight to 05:30.
    today: new Intl.DateTimeFormat("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: bookingConfig.timezone,
    }).format(new Date()),
    booking: {
      todayIso,
      timezone: bookingConfig.timezone,
      daysAhead: bookingConfig.daysAhead,
      customerName,
      calendar,
      upcoming,
    },
  });
  return {
    provider: cfg.provider,
    model: cfg.model as string,
    apiKey: (cfg.api_key as string | null) ?? null,
    baseUrl: (server?.base_url as string | null | undefined) ?? null,
    autoReplyEnabled: !!cfg.auto_reply_enabled,
    maxReplies: (cfg.auto_reply_max_per_conversation as number | null) ?? 3,
    handoffAgentId: (cfg.handoff_agent_id as string | null) ?? null,
    system,
    bookingConfig,
    customerName,
    staff: facts.terms.staff.one,
  };
}

/** The provider call for a prepared assistant. */
export function askFor(a: PreparedAssistant): (turns: ChatTurn[]) => Promise<string> {
  return (turns) =>
    complete({
      provider: a.provider,
      model: a.model,
      apiKey: a.apiKey ? decrypt(a.apiKey) : "",
      baseUrl: a.baseUrl,
      system: a.system,
      turns,
    });
}

/**
 * The actions for one contact. Booking deps load on the first action only
 * (most messages are plain questions). `dryRun` (the test chat) reads
 * real free times and the contact's real appointments but never books,
 * cancels or moves anything; with no contact, "my appointments" is empty.
 */
export function contactTools(
  db: Db,
  {
    accountId,
    conversationId,
    contactId,
    bookingConfig,
    customerName,
    dryRun = false,
  }: { accountId: string; conversationId?: string; contactId: string | null; bookingConfig: BookingConfig; customerName: string | null; dryRun?: boolean },
): { run: (call: ToolCall) => Promise<ToolResult>; load: () => Promise<AiDeps> } {
  let deps: AiDeps | null = null;
  const load = async (): Promise<AiDeps> => {
    if (!deps) {
      // loadDeps reads the contact's name only; a missing contact is fine.
      const loaded = await loadDeps({ accountId, contactId: contactId ?? "00000000-0000-0000-0000-000000000000" }, bookingConfig);
      // Branch names for the "Dr. X – Aluva" headings of offered times.
      const { data: branchRows } = await db.from("branches").select("id, name").eq("account_id", accountId);
      const base = { ...loaded, branches: (branchRows ?? []) as { id: string; name: string }[] };
      const real = contactId ? ownBookings(db, accountId, contactId, base) : emptyBookings;
      deps = dryRun
        ? { ...base, book: async () => "ok", own: { list: real.list, confirm: async () => "ok", cancel: async () => "ok", move: async () => "ok" } }
        : { ...base, own: real };
    }
    return deps;
  };
  const run = async (call: ToolCall): Promise<ToolResult> => {
    let loaded: AiDeps;
    try {
      loaded = await load();
    } catch (err) {
      // Doctors, services or leaves couldn't be read: offer nothing rather than guess.
      console.error("[ai-chat] loading booking data failed:", err);
      return { ok: false, error: "The booking system had a problem. Hand the chat to staff." };
    }
    const result = await runTool(loaded, call);
    if (!dryRun && contactId && call.tool === "book" && result.ok) {
      if (call.name && !customerName) {
        // Like the booking assistant: fill in a missing contact name, never overwrite one.
        await db
          .from("contacts")
          .update({ name: call.name })
          .eq("id", contactId)
          .eq("account_id", accountId)
          .or("name.is.null,name.eq.");
      }
      if (conversationId) {
        const booked = (result as { booked?: { service?: string | null; stylist?: string | null; date?: string; time?: string } }).booked;
        // Tell the model whether the details already went out, so its own
        // reply is one short line rather than the same details again.
        const confirmationSent = await sendAppointmentConfirmedTemplate(
          db,
          accountId,
          conversationId,
          contactId,
          call.start,
          bookingConfig.timezone,
          booked,
        ).catch((err) => {
          console.error("[ai-chat] confirmation template failed:", err);
          return false;
        });
        return { ...result, confirmationSent };
      }
    }
    return result;
  };
  return { run, load };
}

/** The days that can be booked, in the business's own time zone. */
export function bookingDays({ timezone, daysAhead }: BookingConfig): BookingDays {
  const first = localDay(new Date(), timezone);
  return { first, last: addDays(first, daysAhead - 1) };
}

/**
 * The step-by-step booking (flow.ts) for a typed message: from what the
 * model understood to the next question. A failure only means the model
 * answers instead.
 */
export function guideFor(load: () => Promise<AiDeps>, ctx: FlowContext, lang: Lang): (call: ToolCall) => Promise<FlowReply | null> {
  return async (call) => {
    try {
      const deps = await load();
      const { pick, notes } = pickFromCall(deps, call, lang);
      return await nextStep(deps, pick, ctx, notes);
    } catch (err) {
      console.error("[ai-chat] booking step failed:", err);
      return null;
    }
  };
}

const emptyBookings: CustomerBookings = { list: async () => [], cancel: async () => "gone", move: async () => "gone" };

/**
 * The contact's upcoming appointments as prompt lines, e.g.
 * "[id 3f2c2001] Consultation — Dr. Rohan Mathew (Thrissur) — Saturday,
 * 12 December (ഡിസംബർ 12, ശനിയാഴ്ച) at 12:25 pm — scheduled". The id is
 * the same 8-character code my_appointments gives (booking.ts), so
 * cancel / reschedule / confirm resolve it against this contact only.
 * Filtered by account AND contact (service-role client). Empty on error.
 */
async function upcomingLines(db: Db, accountId: string, contactId: string, timeZone: string): Promise<string[]> {
  const { data, error } = await db
    .from("appointments")
    .select("id, service, starts_at, status, doctor:doctors(name, branch:branches(name))")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .in("status", ["scheduled", "confirmed"])
    .gt("starts_at", new Date().toISOString())
    .order("starts_at", { ascending: true })
    .limit(MAX_UPCOMING);
  if (error || !data) return [];
  type One<T> = T | T[] | null;
  const first = <T,>(v: One<T>) => (Array.isArray(v) ? (v[0] ?? null) : v);
  return (data as { id: string; service: string | null; starts_at: string; status: string; doctor: One<{ name: string; branch: One<{ name: string }> }> }[]).map(
    (a) => {
      const start = new Date(a.starts_at);
      const day = localDay(start, timeZone);
      const doctor = first(a.doctor);
      const branch = first(doctor?.branch ?? null)?.name;
      const who = doctor ? ` — ${doctor.name}${branch ? ` (${branch})` : ""}` : "";
      return `[id ${a.id.slice(0, 8)}] ${a.service ?? "Appointment"}${who} — ${dayLabel(day, timeZone)} (${dayLabelMl(day, timeZone)}) at ${timeLabel(start, timeZone)} — ${a.status}`;
    },
  );
}

/** The contact's own appointments; every query filters by account AND contact. */
function ownBookings(db: Db, accountId: string, contactId: string, deps: Pick<AiDeps, "busy">): CustomerBookings {
  const active = ["scheduled", "confirmed"];
  return {
    list: async () => {
      const since = new Date(Date.now() - OWN_HISTORY_DAYS * 86_400_000).toISOString();
      const { data, error } = await db
        .from("appointments")
        // `*`: token (075) when the migration has run, and no error before it.
        .select("*")
        .eq("account_id", accountId)
        .eq("contact_id", contactId)
        .gte("starts_at", since)
        .order("starts_at", { ascending: true })
        .limit(50);
      if (error) throw error;
      return (data ?? []) as OwnAppointment[];
    },
    confirm: async (id) => {
      const { data, error } = await db
        .from("appointments")
        .update({ status: "confirmed" })
        .eq("id", id)
        .eq("account_id", accountId)
        .eq("contact_id", contactId)
        .eq("status", "scheduled")
        .gt("starts_at", new Date().toISOString())
        .select("id");
      if (error) throw error;
      if (data?.length) return "ok";
      const { data: existing } = await db
        .from("appointments")
        .select("status")
        .eq("id", id)
        .eq("account_id", accountId)
        .eq("contact_id", contactId)
        .eq("status", "confirmed")
        .gt("starts_at", new Date().toISOString())
        .maybeSingle();
      return existing ? "already" : "gone";
    },
    cancel: async (id) => {
      const { data, error } = await db
        .from("appointments")
        .update({ status: "cancelled" })
        .eq("id", id)
        .eq("account_id", accountId)
        .eq("contact_id", contactId)
        .in("status", active)
        .gt("starts_at", new Date().toISOString())
        .select("id");
      if (error) throw error;
      return data?.length ? "ok" : "gone";
    },
    move: async (id, to) => {
      // Re-check right before saving, ignoring the booking being moved.
      const around = new Date(to.startsAt.getTime() - 4 * 3_600_000);
      const after = new Date(to.endsAt.getTime() + 4 * 3_600_000);
      const others = (await deps.busy(around, after)).filter((b) => b.id !== id);
      if (to.doctorId && !isFree(to.doctorId, to.startsAt, to.endsAt, others, to.bufferMin)) return "taken";
      const { data, error } = await db
        .from("appointments")
        .update({
          starts_at: to.startsAt.toISOString(),
          ends_at: to.endsAt.toISOString(),
          doctor_id: to.doctorId,
          branch_id: to.branchId,
        })
        .eq("id", id)
        .eq("account_id", accountId)
        .eq("contact_id", contactId)
        .in("status", active)
        .gt("starts_at", new Date().toISOString())
        .select("id");
      if (error?.code === DOUBLE_BOOKED) return "taken"; // another booking won the race
      if (error) throw error;
      return data?.length ? "ok" : "gone";
    },
  };
}

async function run({ accountId, conversationId, contactId, text, replyId, metaMessageId }: AiInbound) {
  const db = supabaseAdmin();
  const none = { replied: false, handedOff: false };

  const assistant = await prepareAssistant(db, accountId, contactId);
  if (!assistant) return none;

  const { data: conv, error: convError } = await db
    .from("conversations")
    .select("ai_mode, assigned_agent_id")
    .eq("id", conversationId)
    .eq("account_id", accountId)
    .maybeSingle();
  // Missing column (061 not run) → no per-chat switch exists yet; stay quiet.
  if (convError || !conv) return none;
  if (effectiveMode(conv.ai_mode as string | null, assistant.autoReplyEnabled) !== "bot") return none;

  const handoff = (reason: string) =>
    handOff(db, {
      accountId,
      conversationId,
      contactId,
      reason,
      agentId: assistant.handoffAgentId ?? (conv.assigned_agent_id as string | null),
    });

  if (!text.trim()) return handoff("They sent an attachment.");

  // The customer's own "/clear" (or /new, /restart, /reset): start over,
  // exactly like the inbox's Start new. Before migration 071 the update
  // fails and the message is answered like any other.
  if (isResetCommand(text)) {
    const { error } = await db
      .from("conversations")
      .update({ ai_context_since: new Date().toISOString(), ai_reply_count: 0, ai_handoff_summary: null })
      .eq("id", conversationId)
      .eq("account_id", accountId);
    if (!error) {
      await sendAsBot(db, accountId, conversationId, RESET_REPLY);
      return { replied: true, handedOff: false };
    }
  }

  // "typing…" while the model works, like a person writing back.
  const stopTyping = metaMessageId ? await startTyping(db, accountId, metaMessageId) : () => {};
  try {
    return await answer(assistant);
  } finally {
    stopTyping();
  }

  async function answer(assistant: PreparedAssistant) {
    const tools = contactTools(db, {
      accountId,
      conversationId,
      contactId,
      bookingConfig: assistant.bookingConfig,
      customerName: assistant.customerName,
    });
    const flowContext: FlowContext = { customerName: assistant.customerName, staff: assistant.staff };

    // A tap on one of our own lists says exactly what it means: no model needed.
    if (replyId?.startsWith("ai:")) {
      const tapped = await tools
        .load()
        .then((deps) => answerTap(deps, replyId, replyLang(text), flowContext, tools.run))
        .catch((err) => {
          console.error("[ai-chat] tap failed, asking the model:", err);
          return null;
        });
      if (tapped) {
        await sendAsBot(db, accountId, conversationId, tapped.text, tapped.payload);
        return { replied: true, handedOff: false };
      }
    }

    let decision;
    let steps;
    let flow;
    try {
      // "Start new" (migration 071): only what was said after it. Separate
      // read so a database without the column keeps working as before.
      const { data: reset } = await db
        .from("conversations")
        .select("ai_context_since")
        .eq("id", conversationId)
        .eq("account_id", accountId)
        .maybeSingle();
      const since = (reset?.ai_context_since as string | null | undefined) ?? null;
      let history = db
        .from("messages")
        .select("sender_type, content_text, interactive_payload, created_at")
        .eq("conversation_id", conversationId);
      if (since) history = history.gt("created_at", since);
      const { data: recent } = await history.order("created_at", { ascending: false }).limit(20);
      const { turns, lastShown } = readHistory((recent ?? []) as HistoryRow[]);
      // A typed answer to "reason for your visit?": on to the summary, no model needed.
      const lastSent = ((recent ?? []) as HistoryRow[]).find((m) => m.sender_type !== "customer");
      const forNote = replyId ? null : askedForNote(lastSent?.interactive_payload);
      if (forNote) {
        const next = await nextStep(await tools.load(), { ...forNote, note: noteFrom(text) }, flowContext).catch((err) => {
          console.error("[ai-chat] reason step failed, asking the model:", err);
          return null;
        });
        if (next) {
          await sendAsBot(db, accountId, conversationId, next.text, next.payload);
          return { replied: true, handedOff: false };
        }
      }
      // The model is next, and it spends the account's own AI quota.
      if (!checkRateLimit(`ai-auto-reply:${accountId}`, RATE_LIMITS.aiAutoReplyAccount).success) {
        console.warn("[ai-chat] account reply limit reached:", { accountId, conversationId });
        if (!checkRateLimit(`ai-limit-notice:${conversationId}`, LIMIT_NOTICE).success) return { replied: false, handedOff: false };
        return handoff("Too many messages came in at once for the assistant to answer.");
      }
      if (!turns.length) turns.push({ role: "user", content: text });
      // A tapped time: give the model its doctor and exact start too.
      const last = turns[turns.length - 1];
      if (last.role === "user" && last.content.endsWith(text.trim())) last.content = expandTap(last.content, replyId);
      ({ decision, steps, flow } = await converse({
        ask: askFor(assistant),
        turns,
        lastShown,
        days: bookingDays(assistant.bookingConfig),
        run: tools.run,
        guide: guideFor(tools.load, flowContext, customerLang(text, lastShown)),
      }));
    } catch (err) {
      console.error("[ai-chat] model call failed:", err);
      return handoff("The assistant couldn't reach the AI provider.");
    }

    if (decision.handoff) return handoff(decision.reason);
    await sendAsBot(db, accountId, conversationId, decision.reply, flow ? flow.payload : replyButtons(decision.reply, decision.buttons, steps));
    return { replied: true, handedOff: false };
  }
}

/** WhatsApp hides "typing…" after 25 seconds; a slow model turn renews it before then. */
const TYPING_RENEW_MS = 20_000;

/**
 * Show "typing…" on the customer's message now and keep it up until the
 * returned stop function is called. Best effort: no WhatsApp config, a
 * Meta error or a network failure only means no indicator — the reply
 * itself never waits on or fails because of it. Scoped by account_id.
 */
async function startTyping(db: Db, accountId: string, messageId: string): Promise<() => void> {
  try {
    const { data: config } = await db
      .from("whatsapp_config")
      .select("phone_number_id, access_token")
      .eq("account_id", accountId)
      .maybeSingle();
    if (!config?.phone_number_id || !config.access_token) return () => {};
    const args = { phoneNumberId: config.phone_number_id as string, accessToken: decrypt(config.access_token as string), messageId };
    const show = () =>
      sendTypingIndicator(args).catch((err) => console.warn("[ai-chat] typing indicator failed:", err instanceof Error ? err.message : err));
    await show();
    const timer = setInterval(show, TYPING_RENEW_MS);
    return () => clearInterval(timer);
  } catch (err) {
    console.warn("[ai-chat] typing indicator skipped:", err instanceof Error ? err.message : err);
    return () => {};
  }
}

/**
 * The booking window for the AI: the booking assistant's settings (time
 * zone, days ahead, notice, slot gap — defaults when never saved), but
 * the business's own opening hours, holidays and closed dates from
 * Settings → Business. Read whether or not the booking bot is enabled:
 * the AI books on its own. Scoped by account_id (service-role client).
 */
async function aiBookingConfig(db: Db, accountId: string, clinic: ClinicSettings): Promise<BookingConfig> {
  const { data, error } = await db.from("booking_settings").select("config").eq("account_id", accountId).maybeSingle();
  const base = parseBookingConfig(error ? null : data?.config);
  const today = localDay(new Date(), base.timezone);
  const days = Array.from({ length: base.daysAhead + 1 }, (_, i) => addDays(today, i));
  return withClinic({ ...base, hours: clinic.hours }, clinic, days);
}

/** Everything the model may answer from, all scoped to the account. */
async function clinicFacts(db: Db, accountId: string, instructions: string | null) {
  const [branding, vocab, clinic, services, doctors] = await Promise.all([
    db.from("app_branding").select("title").eq("id", 1).maybeSingle(),
    // Separate read: before migration 064 the column doesn't exist, and a
    // failed select must not lose the business name above.
    db.from("app_branding").select("vocabulary").eq("id", 1).maybeSingle(),
    db.from("clinic_settings").select("config").eq("account_id", accountId).maybeSingle(),
    db.from("services").select("name, duration_min, is_active").eq("account_id", accountId).is("deleted_at", null),
    db.from("doctors").select("name, is_active, branch:branches(name, is_active, deleted_at)").eq("account_id", accountId).is("deleted_at", null),
  ]);
  type Svc = { name: string; duration_min: number | null; is_active: boolean | null };
  type Branch = { name: string; is_active: boolean | null; deleted_at: string | null };
  type Doc = { name: string; is_active: boolean | null; branch: Branch | Branch[] | null };
  const branchOf = (d: Doc) => (Array.isArray(d.branch) ? d.branch[0] : d.branch) ?? undefined;
  return {
    clinicName: (branding.data?.title as string | null) || "our business",
    terms: resolveTerms(parseVocabulary(vocab.error ? null : vocab.data?.vocabulary), "en"),
    clinic: parseClinicSettings(clinic.data?.config),
    services: ((services.data ?? []) as Svc[])
      .filter((s) => s.is_active !== false)
      .map((s) => ({ name: s.name, minutes: Number(s.duration_min) || 30 })),
    doctors: ((doctors.data ?? []) as Doc[])
      // Nobody at a branch that is switched off or deleted: they can't be booked either (loadDeps).
      .filter((d) => d.is_active !== false && branchOf(d)?.is_active !== false && !branchOf(d)?.deleted_at)
      .map((d) => ({ name: d.name, branch: branchOf(d)?.name })),
    instructions,
  };
}

/** Send `text` and mark it as the bot's (the inbox shows the AI badge). */
async function sendAsBot(db: Db, accountId: string, conversationId: string, text: string, buttons: InteractiveMessagePayload | null = null) {
  const asText = (contentText: string) => sendMessageToConversation(db, accountId, { conversationId, messageType: "text", contentText });
  const sent = buttons
    ? await sendMessageToConversation(db, accountId, { conversationId, messageType: "interactive", interactivePayload: buttons }).catch((err) => {
        // Only when Meta refused it. After a failed save the customer
        // already has the message, and text would be a second copy.
        if (!(err instanceof SendMessageError) || err.code !== "meta_error") throw err;
        console.warn("[ai-chat] buttons refused, sending text:", err.message);
        return asText(buttonsAsText(buttons));
      })
    : await asText(text);
  await db.from("messages").update({ ai_generated: true, sender_type: "bot" }).eq("id", sent.messageId);
}

/**
 * The token of the booking just made at `start` ("YYYY-MM-DD HH:MM", the
 * business's time), e.g. DTC-ALU-26-0001; null before migration 075.
 */
async function bookedToken(db: Db, accountId: string, contactId: string, start: string, timeZone: string): Promise<string | null> {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})/.exec(start.trim());
  if (!m) return null;
  const { data } = await db
    .from("appointments")
    // `*`: no error before 075, when there's no token column.
    .select("*")
    .eq("account_id", accountId)
    .eq("contact_id", contactId)
    .eq("starts_at", zonedInstant(m[1], Number(m[2]) * 60 + Number(m[3]), timeZone).toISOString())
    .neq("status", "cancelled")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const token = (data as { token?: unknown } | null)?.token;
  return typeof token === "string" && token ? token : null;
}

/**
 * Send the approved `appointment_confirmed` WhatsApp template (if the
 * account has one) right after the AI books an appointment, filling
 * {{time}}, {{service}}, {{token_num}} (the booking's token), etc. from
 * the booking.
 */
async function sendAppointmentConfirmedTemplate(
  db: Db,
  accountId: string,
  conversationId: string,
  contactId: string,
  startStr: string,
  timeZone: string,
  booked?: { service?: string | null; stylist?: string | null; date?: string; time?: string },
): Promise<boolean> {
  const { data: tplRow } = await db
    .from("message_templates")
    .select("*")
    .eq("account_id", accountId)
    .eq("name", "appointment_confirmed")
    // Meta's enum, stored verbatim (template-status.ts). This was "approved"
    // and matched nothing, so the confirmation was never sent.
    .eq("status", "APPROVED")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!tplRow) return false;

  const tpl = tplRow as MessageTemplate;
  const { keys, named } = templateVariables(tpl.body_text);
  let params: string[] = [];
  if (keys.length > 0) {
    const day = startStr.trim().slice(0, 10);
    const tokenNum = (await bookedToken(db, accountId, contactId, startStr, timeZone)) ?? (await dayNumber(day));
    const displayTime = booked?.date && booked?.time ? `${booked.date}, ${booked.time}` : booked?.time || startStr;
    const overrides: Record<string, string> = {
      time: displayTime,
      service: booked?.service ?? "",
      token_num: tokenNum,
      token: tokenNum,
      ...(booked?.stylist ? { doctor: booked.stylist, stylist: booked.stylist } : {}),
    };
    if (named) {
      const ctx = await loadAutofillContext(db, accountId, contactId);
      const suggested = suggestTemplateValues(keys, true, ctx);
      params = fillTemplateParams(keys, overrides, suggested).params;
    } else {
      params = [displayTime, booked?.service ?? "", tokenNum].slice(0, keys.length);
    }
  }

  /**
   * Before migration 075 there's no token: the booking's number among that
   * day's appointments instead, as before — the business's own day (a UTC
   * day would split an Indian morning across two dates), cancelled ones not
   * counted.
   */
  async function dayNumber(day: string): Promise<string> {
    const { count } = /^\d{4}-\d{2}-\d{2}$/.test(day)
      ? await db
          .from("appointments")
          .select("id", { count: "exact", head: true })
          .eq("account_id", accountId)
          .neq("status", "cancelled")
          .gte("starts_at", zonedInstant(day, 0, timeZone).toISOString())
          .lt("starts_at", zonedInstant(addDays(day, 1), 0, timeZone).toISOString())
      : { count: 1 };
    return String(Math.max(1, count ?? 1));
  }

  const sent = await sendMessageToConversation(db, accountId, {
    conversationId,
    messageType: "template",
    templateName: tpl.name,
    templateLanguage: tpl.language,
    templateParams: params,
  });
  await db.from("messages").update({ ai_generated: true, sender_type: "bot" }).eq("id", sent.messageId);
  return true;
}

async function handOff(
  db: Db,
  {
    accountId,
    conversationId,
    contactId,
    reason,
    agentId,
  }: { accountId: string; conversationId: string; contactId: string; reason: string; agentId: string | null },
) {
  console.warn("[ai-chat] handoff (silent):", { conversationId, reason });
  const patch: Record<string, unknown> = { ai_handoff_summary: reason };
  if (agentId) patch.assigned_agent_id = agentId;
  await db.from("conversations").update(patch).eq("id", conversationId).eq("account_id", accountId);

  if (agentId) {
    await db.from("notifications").insert({
      account_id: accountId,
      user_id: agentId,
      type: "conversation_assigned",
      conversation_id: conversationId,
      contact_id: contactId,
      actor_user_id: null,
      title: "The AI assistant handed a chat to you",
      body: reason,
    });
  }
  return { replied: false, handedOff: true };
}
