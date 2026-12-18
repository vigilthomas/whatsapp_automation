// ============================================================
// AI assistant — one inbound message's back-and-forth with the model.
// Pure loop, no I/O of its own: the caller passes `ask` (the provider)
// and `run` (the booking actions), so the WhatsApp runner and the
// dry-run test chat share exactly the same logic.
//
//   ask → action? → run it → "ACTION RESULT …" turn → ask again → …
//
// At most MAX_TOOL_ROUNDS actions per inbound message (look up, find
// times and reschedule is three); an unreadable answer is asked for
// once more; if it is still prose, a plain message is sent as it is and
// anything else hands over. Anything else that goes wrong ends in
// a handoff, whose message is always DEFAULT_HANDOFF_REPLY.
// ============================================================

import type { ToolCall, ToolResult } from "./booking";
import { confirmedStart, isAppointmentSummary, isCancelRequest, isDone } from "./buttons";
import { noteInSummary, type FlowReply } from "./flow";
import { DEFAULT_HANDOFF_REPLY, MAX_REPLY, parseModelReply, type ChatTurn, type ModelDecision } from "./model";

/**
 * A message that only says no ("no", "nothing", "no thanks", "വേണ്ട",
 * "ഇല്ല", "മതി"…). Answering "anything else?" with "no" once made the
 * model book the same time again; as a reply to "shall I book it?" it must
 * not book either. So for such a message no action that checks or changes
 * a booking is run — the model is told to just answer.
 */
const DECLINES = new Set([
  "no", "nope", "nah", "no thanks", "no thank you", "no thx", "nothing", "nothing else", "not now", "no need", "thats all", "that s all",
  "illa", "venda", "mathi", "onnum venda", "onnum illa", "venda thanks",
  "വേണ്ട", "ഇല്ല", "മതി", "ഒന്നും വേണ്ട", "ഒന്നും ഇല്ല", "വേണ്ട നന്ദി", "ഇല്ല നന്ദി",
  "नहीं", "nahi", "nahin", "kuch nahi",
]);

export function isDeclineOnly(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return DECLINES.has(t) || DECLINES.has(t.replace(/ (thanks|thank you|thx|നന്ദി)$/, ""));
}

const GUARDED: ReadonlySet<ToolCall["tool"]> = new Set(["find_times", "book", "confirm", "cancel", "reschedule"]);

/**
 * Nothing is saved before the customer has seen it: booking or moving runs
 * only when the message they are answering was a summary with that very
 * date and time. The prompt asks for this too, but a model can skip a
 * prompt step; it can't skip this one.
 */
const NEEDS_SUMMARY: ReadonlySet<ToolCall["tool"]> = new Set(["book", "reschedule"]);

/** The first and last day that can be booked, as YYYY-MM-DD. */
export interface BookingDays {
  first: string;
  last: string;
}

/**
 * The model sometimes writes an old year ("24 december" → 2024-12-24),
 * which read as a day long past. A past date whose day and month fall
 * inside the bookable days means that day; any other date stays as it is,
 * so yesterday is still "already passed".
 */
function rightYear(day: string, { first, last }: BookingDays): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day) || day.slice(0, 10) >= first) return day;
  for (const end of [first, last]) {
    const fixed = end.slice(0, 4) + day.slice(4);
    if (fixed.slice(0, 10) >= first && fixed.slice(0, 10) <= last) return fixed;
  }
  return day;
}

/** Actions allowed while answering one inbound message. */
export const MAX_TOOL_ROUNDS = 4;

/** The text when it is a message for the customer; null for broken JSON or anything naming the internals. */
function plainReply(raw: string): string | null {
  const text = raw.trim().slice(0, MAX_REPLY);
  return !text || /[{}`]|ACTION RESULT|find_times|my_appointments|"(reply|handoff|action)"/i.test(text) ? null : text;
}

export interface ConverseStep {
  call: ToolCall;
  result: ToolResult;
}

export async function converse({
  ask,
  turns,
  run,
  guide,
  lastShown,
  days,
}: {
  ask: (turns: ChatTurn[]) => Promise<string>;
  /** The history; actions and their results are appended to it. */
  turns: ChatTurn[];
  run: (call: ToolCall) => Promise<ToolResult>;
  /**
   * The step-by-step booking (flow.ts): given what the model understood,
   * the next question or the summary, sent as it is. null, or left out:
   * the action runs and the model writes the answer.
   */
  guide?: (call: ToolCall) => Promise<FlowReply | null>;
  /**
   * The one message the customer is answering. A turn joins consecutive
   * messages, and the confirmation card ("Time: … Service: … Token: …")
   * followed by "anything else?" would read as a summary awaiting a yes.
   * Default: the whole previous turn.
   */
  lastShown?: string;
  /** The bookable days, to put right a date the model gave an old year. */
  days?: BookingDays;
}): Promise<{ decision: ModelDecision; steps: ConverseStep[]; flow?: FlowReply }> {
  const steps: ConverseStep[] = [];
  let retried = false;
  // The customer's newest message (consecutive messages are joined by newlines).
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.content.split("\n").pop() ?? "";
  const done = isDone(lastUser);
  const declined = done || isDeclineOnly(lastUser);
  // What that message answers. Read now: the loop appends its own turns.
  const before = turns[turns.length - 2];
  const shown = lastShown ?? (before?.role === "assistant" ? before.content : "");
  const next = async (): Promise<ModelDecision> => {
    const read = (raw: string): ModelDecision => {
      const d = parseModelReply(raw);
      // Asked twice and still prose: when it is a plain message to the
      // customer, send it (Gemini does this after an action, word for word
      // the right reply) rather than leave them with no answer.
      const prose = d.unreadable && retried ? plainReply(raw) : null;
      return prose ? { reply: prose, handoff: false, reason: "" } : d;
    };
    const d = read(await ask(turns));
    if (!d.unreadable || retried) return d;
    retried = true;
    return read(
      await ask([
        ...turns,
        { role: "user", content: '(from the system) Your last answer was not valid JSON. Answer again with ONLY the JSON object; a message to the customer goes inside "reply".' },
      ]),
    );
  };

  let decision = await next();
  while (decision.tool) {
    if (steps.length >= MAX_TOOL_ROUNDS) {
      return {
        decision: { reply: DEFAULT_HANDOFF_REPLY, handoff: true, reason: "The assistant couldn't finish the request." },
        steps,
      };
    }
    const asked = decision.tool;
    const dated = days ? { ...asked, date: rightYear(asked.date, days), start: rightYear(asked.start, days) } : asked;
    // A "yes" typed to a summary: its reason for the visit, if the model left it out.
    const call = dated.tool === "book" && !dated.note && noteInSummary(shown) ? { ...dated, note: noteInSummary(shown) } : dated;
    const unseen = NEEDS_SUMMARY.has(call.tool) && !confirmedStart(shown, call.start);
    if (guide && !declined && (call.tool === "find_times" || unseen)) {
      // Booking something they haven't seen yet: show that summary first.
      const [date = "", time = ""] = unseen ? call.start.trim().split(/[ T]/) : [call.date, call.time];
      const flow = await guide({ ...call, date, time, appointment: call.tool === "book" ? "" : call.appointment });
      if (flow) {
        steps.push({ call, result: { ok: true, next: flow.step } });
        return { decision: { reply: flow.text, handoff: false, reason: "" }, steps, flow };
      }
    }
    const result: ToolResult =
      declined && GUARDED.has(call.tool)
        ? {
            ok: false,
            error: `Not done: their last message only says "${lastUser.trim()}" — that is not a request to book, check, confirm, cancel or move anything. Take no action; just answer it (after something was done: a warm goodbye; after a summary: ask what they would like to change).`,
          }
        : unseen
          ? {
              ok: false,
              error: `Nothing saved yet: they haven't confirmed a summary with this date and time. Reply now with the summary (each detail on its own labelled line, with the date and the time like 12:30 pm), ask "shall I ${call.tool === "book" ? "book" : "move"} it?", and run ${call.tool} only after they agree. If you don't know the time is free, run find_times first.`,
            }
          : call.tool === "cancel" && (!isAppointmentSummary(shown) || isCancelRequest(lastUser))
            ? {
                ok: false,
                error: `Not cancelled yet: show that appointment as a summary (each detail on its own labelled line), ask "shall I cancel it?", and run cancel only after they say yes.`,
              }
            : await run(call);
    steps.push({ call, result });
    turns.push(
      { role: "assistant", content: JSON.stringify({ action: call.tool, ...withoutTool(call) }) },
      { role: "user", content: `ACTION RESULT for ${call.tool} (from the system, not the customer):\n${JSON.stringify(result)}` },
    );
    decision = await next();
  }
  // They just said they need nothing else: no more choices under the goodbye.
  return { decision: done ? { ...decision, buttons: undefined } : decision, steps };
}

/** The call's arguments without empty ones, as the model wrote them. */
function withoutTool(call: ToolCall): Record<string, string> {
  const { tool: _tool, ...args } = call;
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v));
}
