// ============================================================
// AI assistant — booking tools. No I/O of its own: everything goes
// through BookingDeps (src/lib/booking/runner.ts → loadDeps), so it is
// unit-testable with fake deps.
//
// The AI books through the booking assistant's own engine, never around
// it: free times come from `slotsByDay` (opening hours, holidays, leaves,
// existing appointments, each service's buffer, the stylist's own time
// for the service), and saving goes through `deps.book`, which re-checks
// the time right before inserting. So the model can only ever offer and
// book times that are actually free — it never computes availability
// itself.
//
//   find_times      { service, stylist?, date?, after?, appointment? } → free times, by day
//   book            { service, stylist?, start, name? }        → the appointment
//   my_appointments {}                                         → this chat's own bookings
//   cancel          { appointment }                            → cancels one of them
//   reschedule      { appointment, start, stylist? }           → moves one of them
//
// Security: the customer is the WhatsApp sender (the webhook's contact),
// never someone the model names. `my_appointments` takes no arguments and
// `deps.own` is built for that one contact, so the model can't ask for
// anyone else's bookings; cancel/reschedule only act on an id that is in
// that same list (and the database update filters by contact again), so
// an id typed by the customer or invented by the model does nothing.
//
// `start` is "YYYY-MM-DD HH:MM" in the business's own time zone. A book
// call for a time that isn't free fails with the free times that day, so
// the model can offer those instead.
// ============================================================

import { doctorsFor, slotsByDay, withService, type BookDoctor, type BookingDeps, type BookingState } from "@/lib/booking/engine";
import { hhmm } from "@/lib/booking/schedule";
import { minutesOf } from "@/lib/booking/settings";
import { addDays, candidateDays, localDay, timeLabel, weekdayOf, zonedInstant, type Busy, type Slot } from "@/lib/booking/slots";

export const TOOL_NAMES = ["find_times", "book", "my_appointments", "confirm", "cancel", "reschedule"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolCall {
  tool: ToolName;
  service: string;
  /** A stylist's name, or "" / "any" for whoever is free. */
  stylist: string;
  /** find_times: "YYYY-MM-DD" or "" for the next open days. */
  date: string;
  /** book: "YYYY-MM-DD HH:MM", local time. */
  start: string;
  /** book: the customer's name, when they gave one. */
  name: string;
  /** cancel / reschedule (and find_times while rescheduling): an id from my_appointments. */
  appointment: string;
  /** find_times: "HH:MM" — list times from this time of day on ("" = from opening). */
  after: string;
  /**
   * find_times: "HH:MM" — the exact time the customer asked for. The result
   * then says whether that time is free and lists the free times nearest
   * to it, so "is 12:50 free?" is answered by the engine, never guessed.
   */
  time?: string;
  /** find_times: the branch they named. */
  branch?: string;
  /** find_times / book: the reason for the visit they typed; "-" = they skipped it. */
  note?: string;
}

/** One of the sender's own appointments, as the loader returns it. */
export interface OwnAppointment {
  id: string;
  service: string | null;
  doctor_id: string | null;
  branch_id: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  /** DTC-ALU-26-0001 (075); absent before that migration. */
  token?: string | null;
}

/**
 * The sender's own bookings. Built for ONE contact (runner.ts): `list`
 * returns only that contact's appointments (from 30 days back on), and
 * `cancel` / `move` filter by that contact again in the database.
 */
export interface CustomerBookings {
  list: () => Promise<OwnAppointment[]>;
  confirm?: (id: string) => Promise<"ok" | "already" | "gone">;
  cancel: (id: string) => Promise<"ok" | "gone">;
  move: (
    id: string,
    to: { startsAt: Date; endsAt: Date; doctorId: string | null; branchId: string | null; bufferMin: number },
  ) => Promise<"ok" | "taken" | "gone">;
}

/**
 * Booking deps plus the sender's own bookings (absent → those actions fail
 * safely) and branch names (for "Dr. X – Aluva" headings; optional).
 */
export type AiDeps = BookingDeps & { own?: CustomerBookings; branches?: { id: string; name: string }[] };

const ACTIVE = new Set(["scheduled", "confirmed"]);

/** What the model gets back, as JSON. */
export type ToolResult = { ok: true; [key: string]: unknown } | { ok: false; error: string; [key: string]: unknown };

/** Times offered per day: enough to choose from, short enough to read on a phone (and cheap in tokens). */
const MAX_TIMES_PER_DAY = 5;
const HHMM = /^\d{2}:\d{2}$/;
const padTime = (t: string) => (/^\d:\d{2}$/.test(t.trim()) ? `0${t.trim()}` : t.trim());
const padStart = (s: string) => s.trim().replace(/^(\d{4}-\d{2}-\d{2})[ T](\d:\d{2})$/, "$1 0$2");
/** Days returned when the customer didn't name one. */
const DAYS_WHEN_UNSPECIFIED = 2;
/** Stylists shown when the customer didn't name one. */
const MAX_DOCTORS = 3;
/** Times offered around a time the customer asked for. */
const NEAREST_TIMES = 5;
const ANY = /^(any|anyone|any stylist|any doctor|no preference|)$/i;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * A calendar day written out for the customer, in full: "Tuesday, 15
 * December" — never the raw "2026-12-15" (the model once sent
 * "12 ഡിസെം 2026‑12‑12"). Formatted at noon in the business's zone so the
 * day can't slip across midnight.
 */
export function dayLabel(day: string, timeZone: string): string {
  const noon = zonedInstant(day, 12 * 60, timeZone);
  const f = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "long", day: "numeric", month: "long" }).formatToParts(noon);
  const part = (t: string) => f.find((p) => p.type === t)?.value ?? "";
  return `${part("weekday")}, ${part("day")} ${part("month")}`;
}

/** The same day in Malayalam ("ഡിസംബർ 15, ചൊവ്വാഴ്ച"), so the model copies it instead of translating. */
export function dayLabelMl(day: string, timeZone: string): string {
  const noon = zonedInstant(day, 12 * 60, timeZone);
  return new Intl.DateTimeFormat("ml-IN", { timeZone, weekday: "long", day: "numeric", month: "long" }).format(noon);
}

/** Both labels, as every day in an action result carries them. */
const labels = (day: string, timeZone: string) => ({ label: dayLabel(day, timeZone), label_ml: dayLabelMl(day, timeZone) });
/** The same, for a booked / moved / listed appointment's `date`. */
const dateOf = (day: string, deps: BookingDeps) => ({
  date: dayLabel(day, deps.config.timezone),
  date_ml: dayLabelMl(day, deps.config.timezone),
});

/** A name without bracketed parts (nested ones too): "Dr. X (Demo) (Aluva (Demo))" → "dr. x". */
function coreName(s: string): string {
  let out = s;
  for (let i = 0; i < 3 && /\([^()]*\)/.test(out); i++) out = out.replace(/\([^()]*\)/g, " ");
  return norm(out.replace(/[()]/g, " "));
}

/** Exact name first, then a unique partial match ("anjali" → "Anjali Menon"). */
export function matchByName<T extends { name: string }>(items: readonly T[], wanted: string): T | undefined {
  const w = norm(wanted);
  if (!w) return undefined;
  const exact = items.find((i) => norm(i.name) === w);
  if (exact) return exact;
  const partial = items.filter((i) => norm(i.name).includes(w) || w.includes(norm(i.name)));
  if (partial.length === 1) return partial[0];
  // The model sometimes adds to a listed name ("Dr. X (Demo) (Aluva)"): when
  // every candidate is a listed name inside what it wrote, the longest is meant.
  const inside = partial.filter((i) => w.includes(norm(i.name)));
  if (inside.length !== partial.length || inside.length === 0) {
    // Last try: the names without anything in brackets. The model wrote
    // "Dr. Sana Rahman (Thrissur (Demo))" for "Dr. Sana Rahman (Demo)" —
    // the branch added, "(Demo)" lost — and the booking failed at "yes".
    const core = coreName(wanted);
    const same = core ? items.filter((i) => coreName(i.name) === core) : [];
    return same.length === 1 ? same[0] : undefined;
  }
  const longest = inside.reduce((a, b) => (norm(b.name).length > norm(a.name).length ? b : a));
  return inside.filter((i) => norm(i.name).length === norm(longest.name).length).length === 1 ? longest : undefined;
}

interface Resolved {
  state: BookingState;
  stylist: BookDoctor | null;
}

/** Service + stylist → engine state, or an error the model can act on. */
function resolve(deps: BookingDeps, call: ToolCall): Resolved | ToolResult {
  const service = matchByName(deps.services, call.service);
  if (!service) {
    return { ok: false, error: "Unknown service. Use one of these exact names.", services: deps.services.map((s) => s.name) };
  }
  const state = withService({ step: "time", mode: "book" }, service, deps);
  const offering = doctorsFor(state, deps);
  if (ANY.test(call.stylist.trim())) {
    return { state: { ...state, doctorChoice: deps.doctors.length ? "any" : "none" }, stylist: null };
  }
  const stylist = matchByName(offering, call.stylist);
  if (!stylist) {
    return {
      ok: false,
      error: `No stylist by that name offers ${service.name}. Use one of these, or "any".`,
      stylists: offering.map((d) => d.name),
    };
  }
  return { state: { ...state, doctorChoice: stylist.id }, stylist };
}

const isResult = (r: Resolved | ToolResult): r is ToolResult => "ok" in r;

/** "HH:MM" of a slot in the business's zone. */
function localTime(slot: Slot, day: string, deps: BookingDeps): string {
  return hhmm(Math.round((slot.start.getTime() - zonedInstant(day, 0, deps.config.timezone).getTime()) / 60_000));
}

/** One stylist's free times, by day — what an offer is made of. */
interface OfferGroup {
  doctorId: string | null;
  days: { date: string; times: Slot[] }[];
}

/** "Dr. Arjun Pillai – Aluva": the stylist and, when known, their branch. */
function heading(doctorId: string | null, deps: BookingDeps): string {
  const d = doctorId ? deps.doctors.find((x) => x.id === doctorId) : undefined;
  if (!d) return "";
  const branch = (deps as AiDeps).branches?.find((b) => b.id === d.branch_id)?.name;
  return branch ? `${d.name} – ${branch}` : d.name;
}

/**
 * The offer as the customer sees it, written here rather than by the model
 * so every list has the same shape, is in time order and never shows a raw
 * date:
 *
 *   *Dr. Arjun Pillai – Aluva*
 *   • Tuesday, 22 December:
 *       ◦ 10:00 am
 *       ◦ 10:30 am
 *
 *   *Dr. Kavya Nair – Aluva*
 *   • …
 */
function renderOffer(groups: readonly OfferGroup[], deps: BookingDeps, ml: boolean): string {
  const tz = deps.config.timezone;
  return groups
    .map((g) => {
      const head = heading(g.doctorId, deps);
      const days = g.days.map((d) =>
        [`• ${ml ? dayLabelMl(d.date, tz) : dayLabel(d.date, tz)}:`, ...d.times.map((t) => `    ◦ ${timeLabel(t.start, tz)}`)].join("\n"),
      );
      return [...(head ? [`*${head}*`] : []), ...days].join("\n");
    })
    .join("\n\n");
}

/**
 * An offer in an action result: `text` / `text_ml` to copy into the reply,
 * and `days` — the same times as "HH:MM", per stylist and day — for book
 * and reschedule.
 */
function offerResult(groups: readonly OfferGroup[], deps: BookingDeps) {
  return {
    text: renderOffer(groups, deps, false),
    text_ml: renderOffer(groups, deps, true),
    days: groups.flatMap((g) =>
      g.days.map((d) => ({ date: d.date, stylist: stylistName(g.doctorId, deps), times: d.times.map((t) => localTime(t, d.date, deps)) })),
    ),
  };
}

function stylistName(id: string | null, deps: BookingDeps): string | null {
  return id ? (deps.doctors.find((d) => d.id === id)?.name ?? null) : null;
}

/** Deps whose busy list ignores one appointment — the one being moved. */
export function without(deps: BookingDeps, appointmentId: string): BookingDeps {
  if (!appointmentId) return deps;
  return { ...deps, busy: async (from, to) => (await deps.busy(from, to)).filter((b: Busy) => b.id !== appointmentId) };
}

/** Slots in time order, one per time (with "any", the first free stylist — the one bookTime picks too). */
function inOrder(slots: readonly Slot[]): Slot[] {
  const seen = new Set<number>();
  return [...slots]
    .sort((a, b) => a.start.getTime() - b.start.getTime())
    .filter((s) => {
      const t = s.start.getTime();
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });
}

/** The NEAREST_TIMES free slots closest to "HH:MM", back in time order. */
function nearest(slots: readonly Slot[], day: string, hhmmWanted: string, deps: BookingDeps): Slot[] {
  const target = minutesOf(hhmmWanted);
  const away = (s: Slot) => Math.abs(minutesOf(localTime(s, day, deps)) - target);
  return [...slots]
    .sort((a, b) => away(a) - away(b))
    .slice(0, NEAREST_TIMES)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Whole days from `a` to `b` ("YYYY-MM-DD"). */
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Why a day the customer asked for can't be booked, in words the model can pass on. */
function whyNotOpen(day: string, deps: BookingDeps): string {
  const tz = deps.config.timezone;
  const today = localDay(deps.now, tz);
  const last = addDays(today, deps.config.daysAhead - 1);
  const label = dayLabel(day, tz);
  if (day < today) return `${label} has already passed.`;
  if (day > last) return `${label} is too far ahead: bookings can only be made up to ${dayLabel(last, tz)} (${deps.config.daysAhead} days ahead).`;
  const weekday = label.split(",")[0];
  if (!deps.config.hours[weekdayOf(day)].open) return `${label} is a ${weekday}, and we are closed on ${weekday}s.`;
  return `We are closed on ${label} (holiday).`;
}

export async function findTimes(deps: BookingDeps, call: ToolCall): Promise<ToolResult> {
  // While rescheduling, the booking being moved doesn't block its own new time.
  const own = (deps as AiDeps).own;
  const moving = call.appointment && own ? findOwn(await own.list(), call.appointment) : null;
  deps = without(deps, moving?.id ?? "");
  // Moving keeps the same stylist unless the customer names another: with
  // "any", the model once moved a patient to a different doctor unasked.
  if (moving?.doctor_id && ANY.test(call.stylist.trim())) {
    const current = stylistName(moving.doctor_id, deps);
    if (current) call = { ...call, stylist: current };
  }
  const r = resolve(deps, call);
  if (isResult(r)) return r;
  const tz = deps.config.timezone;
  const open = candidateDays(deps.config, deps.now);
  if (open.length === 0) return { ok: false, error: "There are no open days to book in the booking window." };
  if (call.date && !/^\d{4}-\d{2}-\d{2}$/.test(call.date)) return { ok: false, error: 'date must be "YYYY-MM-DD".' };

  const at = padTime(call.time ?? "");
  const wanted = HHMM.test(at) ? at : "";
  const after = padTime(call.after);
  const from = HHMM.test(after) ? after : "";

  // Whose times: the stylist they named, else everyone offering the service
  // (each listed on their own, so the customer can choose), else nobody
  // (a business without stylists: opening hours only).
  const who: (string | null)[] = r.stylist
    ? [r.stylist.id]
    : r.state.doctorChoice === "none"
      ? [null]
      : doctorsFor(r.state, deps).map((d) => d.id);
  const perStylist = await Promise.all(
    who.map(async (id) => ({ id, byDay: await slotsByDay(id ? { ...r.state, doctorChoice: id } : r.state, deps, open) })),
  );
  // One day's times: those nearest the time asked for, else the first from
  // `after` on (else from opening) — in time order either way.
  const pick = (byDay: Map<string, Slot[]>, day: string) => {
    const all = inOrder(byDay.get(day) ?? []);
    return wanted ? nearest(all, day, wanted, deps) : all.filter((t) => !from || localTime(t, day, deps) >= from).slice(0, MAX_TIMES_PER_DAY);
  };
  // One stylist → a couple of days; several → their first day each, so the list stays short.
  const daysEach = who.length === 1 ? DAYS_WHEN_UNSPECIFIED : 1;
  const groupsFor = (days: readonly string[]): OfferGroup[] =>
    perStylist
      .map(({ id, byDay }) => {
        const found: OfferGroup["days"] = [];
        for (const day of days) {
          const times = pick(byDay, day);
          if (times.length) found.push({ date: day, times });
          if (found.length >= daysEach) break;
        }
        return { doctorId: id, days: found.sort((a, b) => a.date.localeCompare(b.date)) };
      })
      .filter((g) => g.days.length > 0)
      // Soonest first; at most MAX_DOCTORS stylists.
      .sort((a, b) => a.days[0].times[0].start.getTime() - b.days[0].times[0].start.getTime())
      .slice(0, MAX_DOCTORS);
  // Other open days, nearest to `day` first.
  const nearDays = (day: string) =>
    open.filter((d) => d !== day).sort((a, b) => Math.abs(daysBetween(day, a)) - Math.abs(daysBetween(day, b)) || a.localeCompare(b));
  const base = { service: r.state.serviceName, stylist: r.stylist?.name ?? "any" };

  if (!call.date) {
    const groups = groupsFor(open);
    if (groups.length === 0) return { ok: false, error: "No free times in the booking window." };
    return { ok: true, ...base, ...offerResult(groups, deps) };
  }

  const requestedDay = { date: call.date, ...labels(call.date, tz) };
  if (!open.includes(call.date)) {
    return {
      ok: false,
      error: whyNotOpen(call.date, deps) + " Tell them why in one short line and offer the times in text instead.",
      requestedDay,
      ...base,
      ...offerResult(groupsFor(nearDays(call.date)), deps),
    };
  }

  const groups = groupsFor([call.date]);
  if (groups.length === 0) {
    return {
      ok: false,
      error: `No free times on ${requestedDay.label}${from && !wanted ? ` from ${timeLabel(zonedInstant(call.date, minutesOf(from), tz), tz)}` : ""}. Offer the times in text instead.`,
      requestedDay,
      ...base,
      ...offerResult(groupsFor(nearDays(call.date)), deps),
    };
  }
  const askedTime = wanted
    ? {
        time: wanted,
        label: timeLabel(zonedInstant(call.date, minutesOf(wanted), tz), tz),
        free: groups.some((g) => g.days.some((d) => d.times.some((t) => localTime(t, call.date, deps) === wanted))),
      }
    : undefined;
  return { ok: true, ...base, ...(askedTime ? { askedTime } : {}), ...offerResult(groups, deps) };
}

const START = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/;

export async function bookTime(deps: BookingDeps, call: ToolCall): Promise<ToolResult> {
  const r = resolve(deps, call);
  if (isResult(r)) return r;
  const m = START.exec(padStart(call.start));
  if (!m) return { ok: false, error: 'start must be "YYYY-MM-DD HH:MM" from a find_times result.' };
  const [, day, time] = m;
  if (!candidateDays(deps.config, deps.now).includes(day)) {
    return { ok: false, error: whyNotOpen(day, deps) };
  }
  // Never the same booking twice (a "no" to "anything else?" once booked
  // it again): the customer already has this service at this time.
  const own = (deps as AiDeps).own;
  if (own) {
    const at = zonedInstant(day, minutesOf(time), deps.config.timezone).getTime();
    const dup = (await own.list()).find(
      (a) => isUpcoming(a, deps.now) && Date.parse(a.starts_at) === at && norm(a.service ?? "") === norm(r.state.serviceName ?? ""),
    );
    if (dup) {
      return {
        ok: false,
        alreadyBooked: describeOwn(dup, deps),
        error: "They already have exactly this appointment. Do not book it again; tell them it is already booked and answer their last message.",
      };
    }
  }

  const slots = inOrder((await slotsByDay(r.state, deps, [day])).get(day) ?? []);
  const wanted = zonedInstant(day, minutesOf(time), deps.config.timezone).getTime();
  const slot = slots.find((s) => s.start.getTime() === wanted);
  if (!slot) {
    return {
      ok: false,
      error: `${dayLabel(day, deps.config.timezone)} ${timeLabel(zonedInstant(day, minutesOf(time), deps.config.timezone), deps.config.timezone)} is not free. Offer these times instead.`,
      ...offerResult(slots.length ? [{ doctorId: r.stylist?.id ?? null, days: [{ date: day, times: nearest(slots, day, time, deps) }] }] : [], deps),
    };
  }

  const stylist = slot.doctorId ? deps.doctors.find((d) => d.id === slot.doctorId) : undefined;
  const result = await deps.book({
    serviceName: r.state.serviceName ?? deps.config.defaultService,
    doctorId: slot.doctorId,
    branchId: stylist?.branch_id ?? null,
    startsAt: slot.start,
    endsAt: slot.end,
    bufferMin: r.state.buffer ?? 0,
    notes: [call.note && call.note !== "-" ? `Reason for visit: ${call.note}` : "", "Booked by the AI assistant on WhatsApp."].filter(Boolean).join("\n"),
  });
  if (result === "taken") return { ok: false, error: "Someone just took that time. Check free times again and offer others." };
  return {
    ok: true,
    booked: {
      service: r.state.serviceName,
      stylist: stylist?.name ?? null,
      ...dateOf(day, deps),
      time: timeLabel(slot.start, deps.config.timezone),
      start: `${day} ${time}`,
    },
  };
}

// ------------------------------------------------------------ the customer's own bookings

/** How an own appointment is shown to the model (and so to the customer). */
function describeOwn(a: OwnAppointment, deps: BookingDeps) {
  const start = new Date(a.starts_at);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: deps.config.timezone }).format(start);
  return {
    id: codeOf(a.id),
    service: a.service,
    stylist: stylistName(a.doctor_id, deps),
    ...dateOf(day, deps),
    time: timeLabel(start, deps.config.timezone),
    status: a.status,
    ...(a.token ? { token: a.token } : {}),
  };
}

/**
 * The short code the model (and so possibly the customer) sees instead of
 * the database id. Resolved back against this contact's own list only.
 */
const CODE_LENGTH = 8;
const codeOf = (id: string) => id.slice(0, CODE_LENGTH);

/** The own appointment a code (or full id) points at; null when none or ambiguous. */
export function findOwn(list: readonly OwnAppointment[], ref: string): OwnAppointment | null {
  const r = ref.trim().toLowerCase();
  if (!r) return null;
  const exact = list.find((a) => a.id.toLowerCase() === r);
  if (exact) return exact;
  if (r.length < CODE_LENGTH) return null;
  const hits = list.filter((a) => a.id.toLowerCase().startsWith(r));
  return hits.length === 1 ? hits[0] : null;
}

export const isUpcoming = (a: OwnAppointment, now: Date) => ACTIVE.has(a.status) && Date.parse(a.starts_at) > now.getTime();

const NOT_YOURS =
  "That is not one of this customer's upcoming appointments. Only use an id from the my_appointments result for this chat.";
const CHANGED = "That appointment changed meanwhile. Call my_appointments again.";

export async function myAppointments(deps: AiDeps): Promise<ToolResult> {
  if (!deps.own) return { ok: false, error: "Appointments can't be looked up right now. Hand the chat to staff." };
  const all = await deps.own.list();
  const now = deps.now.getTime();
  const upcoming = all.filter((a) => isUpcoming(a, deps.now)).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  // What already happened (any status), newest first. Future cancellations aren't "past".
  const past = all.filter((a) => Date.parse(a.starts_at) <= now).sort((a, b) => b.starts_at.localeCompare(a.starts_at));
  // Missed ones are listed on their own so they're never cut off by a busy history.
  const missed = past.filter((a) => a.status === "no_show");
  return {
    ok: true,
    note: "Only this WhatsApp number's own appointments, from the last 30 days on. status: scheduled/confirmed = booked, completed = attended, no_show = missed, cancelled = cancelled. 'missed' lists every missed one in that time.",
    upcoming: upcoming.slice(0, 10).map((a) => describeOwn(a, deps)),
    missed: missed.slice(0, 5).map((a) => describeOwn(a, deps)),
    past: past.slice(0, 6).map((a) => describeOwn(a, deps)),
  };
}

/** The sender's own upcoming appointment with this id, or null. */
async function ownUpcoming(deps: AiDeps, id: string): Promise<OwnAppointment | null> {
  if (!deps.own || !id.trim()) return null;
  const a = findOwn(await deps.own.list(), id);
  return a && isUpcoming(a, deps.now) ? a : null;
}

export async function confirmAppointment(deps: AiDeps, call: ToolCall): Promise<ToolResult> {
  const a = await ownUpcoming(deps, call.appointment);
  if (!a || !deps.own) return { ok: false, error: NOT_YOURS };
  const d = describeOwn(a, deps);
  if (a.status === "confirmed") {
    return { ok: true, alreadyConfirmed: true, confirmed: { service: d.service, stylist: d.stylist, date: d.date, date_ml: d.date_ml, time: d.time } };
  }
  if (!deps.own.confirm) return { ok: false, error: "Confirming isn't available right now." };
  const res = await deps.own.confirm(a.id);
  if (res === "gone") return { ok: false, error: CHANGED };
  return {
    ok: true,
    ...(res === "already" ? { alreadyConfirmed: true } : {}),
    confirmed: { service: d.service, stylist: d.stylist, date: d.date, date_ml: d.date_ml, time: d.time },
  };
}

export async function cancelAppointment(deps: AiDeps, call: ToolCall): Promise<ToolResult> {
  const a = await ownUpcoming(deps, call.appointment);
  if (!a || !deps.own) return { ok: false, error: NOT_YOURS };
  if ((await deps.own.cancel(a.id)) !== "ok") return { ok: false, error: CHANGED };
  const d = describeOwn(a, deps);
  return { ok: true, cancelled: { service: d.service, stylist: d.stylist, date: d.date, date_ml: d.date_ml, time: d.time } };
}

export async function rescheduleAppointment(deps: AiDeps, call: ToolCall): Promise<ToolResult> {
  const a = await ownUpcoming(deps, call.appointment);
  if (!a || !deps.own) return { ok: false, error: NOT_YOURS };
  const free = without(deps, a.id);
  // Same service; the same stylist (by id) unless the customer asked for
  // someone clearly different — a shortened name ("Rahul Nair" for
  // "Rahul Nair (Demo)") still means the current one.
  const current = stylistName(a.doctor_id, deps);
  const asked = norm(call.stylist);
  const same = !asked || (current && (norm(current).includes(asked) || asked.includes(norm(current))));
  const nextStylist = ANY.test(asked) && asked ? "any" : same ? (current ?? "any") : call.stylist;
  const r = resolve(free, {
    ...call,
    service: a.service ?? "",
    stylist: nextStylist,
  });
  if (isResult(r)) {
    return r.ok ? r : { ...r, error: `${r.error} (Rescheduling keeps the service; for another service, book a new appointment.)` };
  }
  const m = START.exec(padStart(call.start));
  if (!m) return { ok: false, error: 'start must be "YYYY-MM-DD HH:MM" from a find_times result.' };
  const [, day, time] = m;
  if (!candidateDays(deps.config, deps.now).includes(day)) {
    return { ok: false, error: whyNotOpen(day, deps) };
  }
  const slots = inOrder((await slotsByDay(r.state, free, [day])).get(day) ?? []);
  const wanted = zonedInstant(day, minutesOf(time), deps.config.timezone).getTime();
  const slot = slots.find((s) => s.start.getTime() === wanted);
  if (!slot) {
    return {
      ok: false,
      error: `${dayLabel(day, deps.config.timezone)} ${timeLabel(zonedInstant(day, minutesOf(time), deps.config.timezone), deps.config.timezone)} is not free. Offer these times instead.`,
      ...offerResult(slots.length ? [{ doctorId: r.stylist?.id ?? null, days: [{ date: day, times: nearest(slots, day, time, deps) }] }] : [], deps),
    };
  }
  const stylist = slot.doctorId ? deps.doctors.find((d) => d.id === slot.doctorId) : undefined;
  const moved = await deps.own.move(a.id, {
    startsAt: slot.start,
    endsAt: slot.end,
    doctorId: slot.doctorId,
    branchId: stylist?.branch_id ?? a.branch_id,
    bufferMin: r.state.buffer ?? 0,
  });
  if (moved === "taken") return { ok: false, error: "Someone just took that time. Check free times again and offer others." };
  if (moved === "gone") return { ok: false, error: CHANGED };
  const was = describeOwn(a, deps);
  return {
    ok: true,
    moved: {
      service: a.service,
      stylist: stylist?.name ?? null,
      ...dateOf(day, deps),
      time: timeLabel(slot.start, deps.config.timezone),
      was: { date: was.date, date_ml: was.date_ml, time: was.time },
    },
  };
}

/** Run one tool call. Never throws: a failure is a result the model can explain. */
export async function runTool(deps: AiDeps, call: ToolCall): Promise<ToolResult> {
  try {
    switch (call.tool) {
      case "book":
        return await bookTime(deps, call);
      case "my_appointments":
        return await myAppointments(deps);
      case "confirm":
        return await confirmAppointment(deps, call);
      case "cancel":
        return await cancelAppointment(deps, call);
      case "reschedule":
        return await rescheduleAppointment(deps, call);
      default:
        return await findTimes(deps, call);
    }
  } catch (err) {
    console.error(`[ai-chat] ${call.tool} failed:`, err);
    return { ok: false, error: "The booking system had a problem. Hand the chat to staff." };
  }
}
