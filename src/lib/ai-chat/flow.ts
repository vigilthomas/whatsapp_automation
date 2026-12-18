// ============================================================
// AI assistant — booking one small choice at a time.
//
//   service → branch → doctor → date → time → name → reason → summary → booked
//
// `nextStep` looks at what is already known and asks for the first thing
// that isn't, as a WhatsApp list. A step with only one possible answer is
// skipped, so "Dr. Arjun tomorrow 11 am for a cleaning" goes straight to
// the summary and "I want a cleaning" continues at the branch. The same
// function serves both ways in:
//   typed   the model reads the message and sends find_times with the
//           details it found (`pickFromCall`)
//   tapped  the row's own id holds every choice so far (`readTap`), so a
//           tap needs no model call: quick, and no AI quota used
//
// Nothing is stored: an old list still works, because its choices are in
// its ids and free times are read again on every step. A choice that is no
// longer possible is dropped with a one-line note, and that step is asked
// again.
//
// A step with three choices or fewer goes out as buttons, not a list to
// open (`list`). Times read as ranges ("2:30 – 2:45 pm", the clinic's time
// between appointments) with the part of the day under them. The reason
// for the visit is optional: one Skip button, or they type it.
//
// Ids are short prefixes of the database ids, looked up only among this
// account's services, doctors and branches and this contact's own
// appointments (`deps`), so an invented id matches nothing.
// ============================================================

import { doctorsFor, slotsByDay, withService, type BookDoctor } from "@/lib/booking/engine";
import { hhmm } from "@/lib/booking/schedule";
import { minutesOf } from "@/lib/booking/settings";
import { addDays, candidateDays, localDay, timeLabel, weekdayOf, zonedInstant, type Slot } from "@/lib/booking/slots";
import { validateInteractivePayload, type InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import { INTERACTIVE_LIMITS } from "@/lib/whatsapp/meta-api";
import { findOwn, isUpcoming, matchByName, without, type AiDeps, type OwnAppointment, type ToolCall, type ToolResult } from "./booking";
import { BUTTON_LABELS, cut, menuButtons, optionsList, shortDay, type Lang } from "./buttons";
import { FLOW_TEXT, fullDay, staffWord } from "./flow-text";

/** What is chosen so far. */
export interface Pick {
  lang: Lang;
  service?: string;
  branch?: string;
  /** A doctor's id, or "any". */
  doctor?: string;
  /** "YYYY-MM-DD" */
  date?: string;
  /** "HH:MM" */
  time?: string;
  /** Times from this hour on ("evening"). */
  after?: string;
  /** Moving this appointment instead of booking a new one. */
  appointment?: string;
  name?: string;
  /** The reason for the visit, typed by them; "-" when they skipped it. */
  note?: string;
  /** First row of a long list. */
  from?: string;
  /** Not a choice but a command. */
  go?: "yes" | "no" | "doctor" | "soon";
}

export interface FlowReply {
  step: "service" | "branch" | "doctor" | "date" | "time" | "name" | "note" | "summary" | "done";
  text: string;
  /** The same text with its list or buttons; null when there is nothing to tap. */
  payload: InteractiveMessagePayload | null;
}

export interface FlowContext {
  /** The contact's saved name. */
  customerName: string | null;
  /** The business's word for a doctor, in English ("Doctor", "Stylist"). */
  staff: string;
}

// ------------------------------------------------------------ ids

const PREFIX = "ai:f|";
const KEYS = {
  lang: "l",
  service: "s",
  branch: "b",
  doctor: "d",
  date: "o",
  time: "t",
  after: "f",
  appointment: "a",
  name: "n",
  note: "r",
  from: "p",
  go: "g",
} as const satisfies Record<keyof Pick, string>;
const FIELDS = Object.keys(KEYS) as (keyof Pick)[];
const SHORTENED: ReadonlySet<keyof Pick> = new Set(["service", "branch", "doctor", "appointment"]);
const short = (id: string) => id.slice(0, 8);
/** Typed by the customer: kept in the id, shortened to this many characters. */
const TYPED = { name: 40, note: 60 } as const;
/** `note` when they chose not to give a reason. */
export const SKIPPED = "-";
/** The time they get may move by this much either way; said with the times and the summary. */
export const TIME_VARIES_MIN = 15;

function idOf(pick: Pick): string {
  return (
    PREFIX +
    FIELDS.flatMap((k) => {
      const v = pick[k];
      if (!v) return [];
      return [`${KEYS[k]}=${SHORTENED.has(k) ? short(v) : k in TYPED ? v.replace(/[|\n]/g, " ").slice(0, TYPED[k as keyof typeof TYPED]) : v}`];
    }).join("|")
  );
}

/** The choices in a tapped row's or button's id; null when the tap isn't ours. */
export function readTap(id: string | null | undefined): Pick | null {
  if (!id?.startsWith(PREFIX)) return null;
  const pick: Record<string, string> = { lang: "en" };
  for (const part of id.slice(PREFIX.length).split("|")) {
    const at = part.indexOf("=");
    const key = FIELDS.find((k) => KEYS[k] === part.slice(0, at));
    if (key) pick[key] = part.slice(at + 1);
  }
  if (!Object.hasOwn(FLOW_TEXT, pick.lang)) pick.lang = "en";
  return pick as unknown as Pick;
}

function byId<T extends { id: string }>(items: readonly T[], id: string | undefined): T | undefined {
  if (!id) return undefined;
  const hits = items.filter((x) => x.id === id || short(x.id) === id);
  return hits.length === 1 ? hits[0] : undefined;
}

/** What the model understood from a typed message, as choices. A doctor who can't do it is left out, with a note. */
export function pickFromCall(deps: AiDeps, call: ToolCall, lang: Lang): { pick: Pick; notes: string[] } {
  const notes: string[] = [];
  const service = matchByName(deps.services, call.service);
  const asked = call.stylist.trim();
  let doctor: string | undefined;
  if (/^(any\b|no preference$)/i.test(asked)) doctor = "any";
  else if (asked) {
    const known = matchByName(deps.doctors, asked);
    if (known && service && !offering(deps, service.id).some((d) => d.id === known.id)) notes.push(FLOW_TEXT[lang].notOffered(known.name, service.name));
    else doctor = known?.id;
  }
  const clock = (s?: string) => (/^\d{1,2}:\d{2}$/.test((s ?? "").trim()) ? s!.trim().padStart(5, "0") : undefined);
  return {
    pick: {
      lang,
      service: service?.id,
      branch: matchByName(deps.branches ?? [], call.branch ?? "")?.id,
      doctor,
      date: /^\d{4}-\d{2}-\d{2}$/.test(call.date.trim()) ? call.date.trim() : undefined,
      time: clock(call.time),
      after: clock(call.after),
      appointment: call.appointment.trim() || undefined,
      name: call.name.trim() || undefined,
      note: call.note?.trim() || undefined,
    },
    notes,
  };
}

const stateFor = (deps: AiDeps, serviceId: string) => withService({ step: "time", mode: "book" }, byId(deps.services, serviceId), deps);
const offering = (deps: AiDeps, serviceId: string): BookDoctor[] => doctorsFor(stateFor(deps, serviceId), deps);

// ------------------------------------------------------------ the steps

/** The question for the first choice still missing. null: can't be done here, so the model answers. */
export async function nextStep(allDeps: AiDeps, asked: Pick, ctx: FlowContext, given: readonly string[] = []): Promise<FlowReply | null> {
  const pick = { ...asked };
  const notes = [...given];
  const { lang } = pick;
  const t = FLOW_TEXT[lang];
  const tz = allDeps.config.timezone;
  const day = (d: string) => fullDay(d, tz, lang);
  const ahead = allDeps.config.daysAhead;

  // Moving an appointment: its service stays, its doctor too unless changed.
  let moving: OwnAppointment | null = null;
  if (pick.appointment) {
    moving = allDeps.own ? findOwn(await allDeps.own.list(), pick.appointment) : null;
    if (!moving || !isUpcoming(moving, allDeps.now)) return menu(lang, t.gone);
    const service = matchByName(allDeps.services, moving.service ?? "");
    if (!service) return null;
    pick.service = service.id;
    if (!pick.doctor && pick.go !== "doctor") pick.doctor = moving.doctor_id ?? undefined;
  }

  // The booking being moved doesn't block its own new time; one look at the calendar per message.
  const base = without(allDeps, moving?.id ?? "");
  const looked = new Map<string, ReturnType<AiDeps["busy"]>>();
  const deps: AiDeps = {
    ...base,
    busy: (from, to) => {
      const key = `${from.getTime()}-${to.getTime()}`;
      const found = looked.get(key) ?? base.busy(from, to);
      looked.set(key, found);
      return found;
    },
  };

  // A day that can't be booked whatever the service: say so first.
  const open = candidateDays(deps.config, deps.now);
  const today = localDay(deps.now, tz);
  if (pick.date && !open.includes(pick.date)) {
    const last = addDays(today, ahead - 1);
    notes.push(
      pick.date < today ? t.past(day(pick.date)) : pick.date > last ? t.tooFar(day(last)) : t.closed(day(pick.date), deps.config.hours[weekdayOf(pick.date)].open),
    );
    pick.date = undefined;
  }
  const clock = (time: string) => timeLabel(zonedInstant(pick.date ?? today, minutesOf(time), tz), tz);
  // "2:30 – 2:45 pm": from the start to the next one on the clinic's grid.
  const range = (time: string) => {
    const [from, to] = [clock(time), clock(hhmm(minutesOf(time) + deps.config.slotMinutes))];
    const half = (s: string) => s.slice(-2);
    return half(from) === half(to) ? `${from.slice(0, -3)} – ${to}` : `${from} – ${to}`;
  };
  const period = (time: string) => t.period[time < "12:00" ? "morning" : time < "16:00" ? "afternoon" : "evening"];

  // 1. Service
  const service = byId(deps.services, pick.service) ?? (deps.services.length === 1 ? deps.services[0] : undefined);
  if (!service) {
    if (!deps.services.length) return null;
    return list({
      step: "service",
      pick,
      above: [...notes, context(pick.date && day(pick.date), pick.time && clock(pick.time))],
      question: t.askService,
      button: t.chooseService,
      rows: deps.services.map((s) => ({ title: s.name, description: t.minutes(s.duration_min), pick: { ...pick, service: s.id, from: undefined } })),
    });
  }
  pick.service = service.id;

  // Who could take it and when they are free ("" = a business without doctors).
  const free = new Map<string, Map<string, Slot[]>>();
  const state = stateFor(deps, service.id);
  await Promise.all(
    (deps.doctors.length ? offering(deps, service.id).map((d) => d.id) : [""]).map(async (id) => {
      const days = [...(await slotsByDay({ ...state, doctorChoice: id || "none" }, deps, open))].filter(([, slots]) => slots.length);
      if (days.length) free.set(id, new Map(days));
    }),
  );
  if (!free.size) return menu(lang, [...notes, t.noTimes(service.name, ahead)].join("\n"));
  const people = deps.doctors.filter((d) => free.has(d.id));
  const branchName = (id: string | null | undefined) => deps.branches?.find((b) => b.id === id)?.name;
  const startOf = (slot: Slot, date: string) => hhmm(Math.round((slot.start.getTime() - zonedInstant(date, 0, tz).getTime()) / 60_000));
  const isFreeAt = (d: BookDoctor, date: string, time: string) => !!free.get(d.id)?.get(date)?.some((s) => startOf(s, date) === time);

  // A chosen doctor or branch that can't be had after all.
  if (pick.doctor && pick.doctor !== "any") {
    const chosen = byId(deps.doctors, pick.doctor);
    pick.doctor = people.find((d) => d.id === chosen?.id)?.id;
    if (chosen && !pick.doctor) notes.push(t.doctorFull(chosen.name, ahead));
  }
  let branch = byId(deps.branches ?? [], pick.branch);
  const inBranch = (d: BookDoctor) => !branch || !d.branch_id || d.branch_id === branch.id;
  if (branch && !people.some(inBranch)) {
    notes.push(t.branchFull(branch.name, ahead));
    branch = undefined;
  }
  // "Change doctor" where this branch has nobody else: show the other branches' too.
  if (pick.go === "doctor" && people.filter(inBranch).length < 2) branch = undefined;
  pick.branch = branch?.id;

  // 2 and 3. Branch and doctor
  if (people.length && (!pick.doctor || pick.doctor === "any")) {
    let pool = people.filter(inBranch);
    // A day or time already named: only those free then. Nobody is → drop it and say so.
    if (pick.date) {
      const { date } = pick;
      const thatDay = pool.filter((d) => free.get(d.id)!.has(date));
      if (thatDay.length) pool = thatDay;
      else {
        notes.push(t.dayFull(day(date)));
        pick.date = undefined;
      }
    }
    if (pick.date && pick.time) {
      const { date, time } = pick;
      const then = pool.filter((d) => isFreeAt(d, date, time));
      if (then.length) pool = then;
      else {
        notes.push(t.timeTaken(clock(time), day(date)));
        // Keep looking around the hour they wanted.
        pick.after ??= time;
        pick.time = undefined;
      }
    }
    const rest: Pick = { ...pick, go: undefined, from: undefined };
    const when = [pick.date && day(pick.date), pick.time && clock(pick.time)];

    const branches = (deps.branches ?? []).filter((b) => pool.some((d) => d.branch_id === b.id));
    if (!branch && branches.length > 1 && !pick.go) {
      return list({
        step: "branch",
        pick,
        above: [...notes, context(service.name, ...when)],
        question: t.askBranch,
        button: t.chooseBranch,
        rows: branches.map((b) => ({
          title: b.name,
          description: t.doctors(pool.filter((d) => d.branch_id === b.id).length, ctx.staff),
          pick: { ...rest, branch: b.id },
        })),
      });
    }
    if (pick.go === "soon") {
      const first = pool
        .flatMap((d) => [...free.get(d.id)!].map(([date, slots]) => ({ id: d.id, date, slot: slots[0] })))
        .reduce((a, b) => (b.slot.start < a.slot.start ? b : a));
      Object.assign(pick, { doctor: first.id, date: first.date, time: startOf(first.slot, first.date), go: undefined });
    } else if (pool.length === 1 && pick.go !== "doctor") {
      pick.doctor = pool[0].id;
    } else if (pick.doctor !== "any" || pick.go === "doctor") {
      const extras: Row[] = [];
      if (pool.length > 1) {
        extras.push({ title: t.anyDoctor(ctx.staff), pick: { ...rest, doctor: "any" } });
        if (!pick.date) extras.push({ title: t.soonest, pick: { ...rest, go: "soon" } });
      }
      return list({
        step: "doctor",
        pick,
        above: [...notes, context(service.name, branch?.name, ...when)],
        question: t.askDoctor(ctx.staff),
        button: t.chooseDoctor(ctx.staff),
        rows: pool.map((d) => ({
          title: d.name,
          description: [branch ? null : branchName(d.branch_id), pick.date ? null : t.nextFree(shortDay([...free.get(d.id)!.keys()][0], lang))]
            .filter(Boolean)
            .join(" · "),
          pick: { ...rest, doctor: d.id, branch: d.branch_id ?? pick.branch },
        })),
        extras,
      });
    }
  }

  // The free times of whoever is meant, one per start ("any": the first doctor free then).
  const who = !people.length ? [""] : pick.doctor === "any" ? people.filter(inBranch).map((d) => d.id) : [pick.doctor!];
  const days = new Map<string, { time: string; doctor: string }[]>();
  for (const date of open) {
    const starts = new Map<string, string>();
    for (const id of who) {
      for (const s of free.get(id)?.get(date) ?? []) {
        const time = startOf(s, date);
        if (!starts.has(time)) starts.set(time, id);
      }
    }
    if (starts.size) days.set(date, [...starts].map(([time, doctor]) => ({ time, doctor })).sort((a, b) => a.time.localeCompare(b.time)));
  }
  const person = people.find((d) => d.id === pick.doctor);
  const whom = person ? [person.name, branchName(person.branch_id)].filter(Boolean).join(" – ") : branch?.name;
  const kept: Pick = { ...pick, time: undefined, from: undefined, go: undefined };
  const otherDoctor: Row[] =
    people.length > 1 ? [{ title: t.changeDoctor(ctx.staff), pick: { ...kept, doctor: undefined, date: undefined, after: undefined, go: "doctor" } }] : [];

  // 4. Date
  if (pick.date && !days.has(pick.date)) {
    notes.push(t.dayFull(day(pick.date)));
    pick.date = undefined;
  }
  if (!pick.date) {
    const tomorrow = addDays(today, 1);
    return list({
      step: "date",
      pick,
      above: [...notes, context(service.name, whom, pick.time && clock(pick.time))],
      question: t.askDate,
      button: t.chooseDate,
      rows: [...days].map(([date, times]) => ({
        title: shortDay(date, lang),
        description: [date === today ? t.today : date === tomorrow ? t.tomorrow : null, t.freeTimes(times.length)].filter(Boolean).join(" · "),
        pick: { ...pick, date, from: undefined, go: undefined },
      })),
      extras: otherDoctor,
      more: t.moreDates,
      back: t.firstDates,
    });
  }

  // 5. Time
  const times = days.get(pick.date)!;
  const slot = times.find((x) => x.time === pick.time);
  if (!slot) {
    if (pick.time) notes.push(t.timeTaken(clock(pick.time), day(pick.date)));
    let { from } = pick;
    const wanted = pick.after ?? pick.time;
    if (wanted && !from) {
      const i = times.findIndex((x) => x.time >= wanted);
      if (i < 0 && pick.after) notes.push(t.noneAfter(clock(pick.after)));
      // Around one exact time, the time just before it is worth showing too.
      from = String(i < 0 ? Math.max(0, times.length - 5) : pick.after ? i : Math.max(0, i - 1));
    }
    const rest: Pick = { ...kept, after: undefined };
    return list({
      step: "time",
      pick: { ...rest, from },
      above: [...notes, context(service.name, whom, day(pick.date))],
      question: `${t.askTime}\n\n${t.timeVaries(TIME_VARIES_MIN)}`,
      button: BUTTON_LABELS[lang].chooseTime,
      rows: times.map((x) => ({
        title: range(x.time),
        description: [period(x.time), pick.doctor === "any" ? people.find((d) => d.id === x.doctor)?.name : null].filter(Boolean).join(" · "),
        pick: { ...rest, time: x.time, ...(x.doctor ? { doctor: x.doctor } : {}) },
      })),
      extras: [{ title: t.changeDate, pick: { ...rest, date: undefined } }, ...otherDoctor],
      more: t.moreTimes,
      back: t.firstTimes,
    });
  }

  // 6. The name if we don't have one, the reason for the visit, then the summary to say yes to
  const taker = people.find((d) => d.id === slot.doctor);
  const at = branchName(taker?.branch_id);
  const name = pick.name || ctx.customerName;
  const date = day(pick.date);
  const known = context(service.name, [taker?.name, at].filter(Boolean).join(" – "), date, clock(slot.time));
  if (!moving && !name) {
    return { step: "name", text: [...notes, known, "", t.askName].join("\n"), payload: null };
  }
  const done: Pick = { ...pick, doctor: taker?.id, after: undefined, from: undefined, go: undefined };
  if (!moving && !pick.note) {
    return reply("note", {
      kind: "buttons",
      body: [...notes, known, "", t.askNote].join("\n").trim(),
      buttons: [{ id: idOf({ ...done, note: SKIPPED }), title: t.skip }],
    });
  }
  const note = pick.note && pick.note !== SKIPPED ? pick.note : undefined;
  const line = (label: string, value: string | undefined | null) => (value ? [`*${label}:* ${value}`] : []);
  const was = moving ? new Date(moving.starts_at) : null;
  const body = [
    ...notes,
    t.check,
    "",
    ...(was ? line(t.label.was, `${day(localDay(was, tz))}, ${timeLabel(was, tz)}`) : []),
    ...line(t.label.service, service.name),
    ...line(staffWord(lang, ctx.staff), taker?.name),
    ...line(t.label.branch, at),
    ...line(t.label.date, date),
    ...line(t.label.time, clock(slot.time)),
    ...(moving ? [] : line(t.label.name, name)),
    ...line(t.label.note, note),
    "",
    t.timeVaries(TIME_VARIES_MIN),
    "",
    moving ? t.shallMove : t.shallBook,
  ].join("\n");
  const [yes, change, no] = BUTTON_LABELS[lang][moving ? "move" : "book"];
  return reply("summary", {
    kind: "buttons",
    body,
    buttons: [
      { id: idOf({ ...done, go: "yes" }), title: yes },
      { id: idOf({ ...done, time: undefined }), title: change },
      { id: idOf({ lang, appointment: pick.appointment, go: "no" }), title: no },
    ],
  });
}

// ------------------------------------------------------------ the reason for the visit

/** Words that mean "no reason to give" (lower case, punctuation removed). */
const NO_NOTE = new Set([
  "skip", "no", "nope", "nothing", "none", "nil", "na", "no reason", "nothing special",
  "illa", "venda", "onnum illa", "onnumilla", "ഇല്ല", "വേണ്ട", "ഒന്നുമില്ല", "ഒന്നും ഇല്ല", "ഒഴിവാക്കുക",
  "nahi", "nahin", "kuch nahi", "नहीं", "कुछ नहीं", "छोड़ें",
]);

/**
 * The choices a "reason for your visit?" message was asked with, read from
 * its Skip button; null for any other message. So a typed answer to it
 * ("Cold") goes straight on to the summary without the model, which could
 * drop the reason and make the question come back.
 */
export function askedForNote(payload: unknown): Pick | null {
  const p = payload as { kind?: unknown; buttons?: { id?: unknown }[] } | null;
  if (p?.kind !== "buttons" || p.buttons?.length !== 1 || typeof p.buttons[0].id !== "string") return null;
  const pick = readTap(p.buttons[0].id);
  return pick?.note === SKIPPED ? { ...pick, note: undefined } : null;
}

/** Their typed answer as the reason; SKIPPED when it only says no. */
export function noteFrom(text: string): string {
  const said = text.replace(/\s+/g, " ").trim();
  const bare = said.toLowerCase().replace(/[.!,?…]/g, "").trim();
  return !bare || NO_NOTE.has(bare) ? SKIPPED : said.slice(0, TYPED.note);
}

/** The reason on a summary's "*Reason:*" line (any language), or "". */
export function noteInSummary(shown: string): string {
  const labels = Object.values(FLOW_TEXT).map((t) => t.label.note);
  for (const line of shown.split("\n")) {
    const m = /^\*([^*:]+):\*\s*(.+)$/.exec(line.trim());
    if (m && labels.includes(m[1].trim())) return m[2].trim();
  }
  return "";
}

// ------------------------------------------------------------ taps

/**
 * Answer a tap without the model. null: not one of ours, or something
 * unexpected, so the model answers it like a typed message.
 */
export async function answerTap(
  deps: AiDeps,
  replyId: string | null | undefined,
  lang: Lang,
  ctx: FlowContext,
  run: (call: ToolCall) => Promise<ToolResult>,
): Promise<FlowReply | null> {
  const option = /^ai:(?:menu|manage|more):([a-z]+)$/.exec(replyId ?? "")?.[1];
  // Everything else the menu offers, as a list (each row answered as before).
  if (option === "more") return reply("done", optionsList(FLOW_TEXT[lang].whatNext, "more", lang));
  if (option === "book") return nextStep(deps, { lang }, ctx);
  if (option === "move") return chooseOwn(deps, lang, ctx);
  if (option === "done") return { step: "done", text: FLOW_TEXT[lang].goodbye, payload: null };

  const pick = readTap(replyId);
  if (!pick) return null;
  const t = FLOW_TEXT[pick.lang];
  if (pick.go === "no") return menu(pick.lang, pick.appointment ? t.kept : t.notBooked);
  if (pick.go !== "yes") return nextStep(deps, pick, ctx);

  // Yes: exactly what that summary showed.
  const service = byId(deps.services, pick.service);
  const doctor = byId(deps.doctors, pick.doctor);
  if (!service || !pick.date || !pick.time || (pick.doctor && !doctor)) return null;
  const result = await run({
    tool: pick.appointment ? "reschedule" : "book",
    service: service.name,
    stylist: doctor?.name ?? "any",
    date: "",
    start: `${pick.date} ${pick.time}`,
    name: pick.name ?? "",
    appointment: pick.appointment ?? "",
    after: "",
    note: pick.note && pick.note !== SKIPPED ? pick.note : "",
  });
  const tz = deps.config.timezone;
  const when = `${fullDay(pick.date, tz, pick.lang)}, ${timeLabel(zonedInstant(pick.date, minutesOf(pick.time), tz), tz)}`;
  if (result.ok) {
    // One line, not a labelled summary: that layout means "waiting for a yes".
    if (pick.appointment) return menu(pick.lang, t.moved(when, doctor?.name));
    return menu(pick.lang, result.confirmationSent ? "" : t.booked(service.name, when, doctor?.name));
  }
  if (result.alreadyBooked) return menu(pick.lang, t.already);
  // Taken meanwhile: the steps find that out themselves and offer other times.
  // The same summary again would look like the yes was ignored.
  const again = await nextStep(deps, { ...pick, go: undefined }, ctx);
  return again?.step === "summary" ? null : again;
}

/** Reschedule from the menu: straight to the dates with one appointment, else ask which. */
async function chooseOwn(deps: AiDeps, lang: Lang, ctx: FlowContext): Promise<FlowReply | null> {
  if (!deps.own) return null;
  const t = FLOW_TEXT[lang];
  const tz = deps.config.timezone;
  const mine = (await deps.own.list()).filter((a) => isUpcoming(a, deps.now)).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  if (!mine.length) return menu(lang, t.noneBooked);
  if (mine.length === 1) return nextStep(deps, { lang, appointment: mine[0].id }, ctx);
  return list({
    step: "date",
    pick: { lang },
    above: [],
    question: t.askWhich,
    button: t.chooseOne,
    rows: mine.slice(0, INTERACTIVE_LIMITS.maxListRowsTotal).map((a) => {
      const start = new Date(a.starts_at);
      return {
        title: `${shortDay(localDay(start, tz), lang)}, ${timeLabel(start, tz)}`,
        description: [a.service, deps.doctors.find((d) => d.id === a.doctor_id)?.name].filter(Boolean).join(" – "),
        pick: { lang, appointment: a.id },
      };
    }),
  });
}

// ------------------------------------------------------------ building the message

interface Row {
  title: string;
  description?: string;
  pick: Pick;
}

/** Choices already made, on one line. Not "Label: value" lines, which would read as a summary. */
function context(...parts: (string | false | null | undefined)[]): string {
  const said = parts.filter(Boolean).join(" · ");
  return said ? `*${said}*` : "";
}

function reply(step: FlowReply["step"], payload: InteractiveMessagePayload): FlowReply {
  return { step, text: payload.body, payload: validateInteractivePayload(payload).ok ? payload : null };
}

/** "Anything else?" with its three buttons, under an optional first line. */
function menu(lang: Lang, line: string): FlowReply {
  return reply("done", menuButtons([line, FLOW_TEXT[lang].anythingElse].filter(Boolean).join("\n\n"), lang));
}

/** One step as a list: a page of `rows` (from row `pick.from`), then `extras`, at most ten in all. */
function list({
  step,
  pick,
  above,
  question,
  button,
  rows,
  extras = [],
  more = FLOW_TEXT[pick.lang].more,
  back = FLOW_TEXT[pick.lang].back,
}: {
  step: FlowReply["step"];
  pick: Pick;
  above: readonly string[];
  question: string;
  button: string;
  rows: readonly Row[];
  extras?: readonly Row[];
  more?: string;
  back?: string;
}): FlowReply {
  const room = INTERACTIVE_LIMITS.maxListRowsTotal - extras.length;
  const start = rows.length <= room ? 0 : Math.min(Math.max(0, Number(pick.from) || 0), rows.length - 1);
  const left = room - (start > 0 ? 1 : 0);
  const shown = rows.slice(start, start + (rows.length - start > left ? left - 1 : left));
  const end = start + shown.length;
  const row = (r: Row) => ({
    id: idOf(r.pick),
    title: cut(r.title, INTERACTIVE_LIMITS.listRowTitleMaxLength),
    ...(r.description ? { description: cut(r.description, INTERACTIVE_LIMITS.listRowDescriptionMaxLength) } : {}),
  });
  const others = [
    ...(end < rows.length ? [{ title: more, pick: { ...pick, from: String(end) } }] : []),
    ...(start > 0 ? [{ title: back, pick: { ...pick, from: "0" } }] : []),
    ...extras,
  ];
  // Notes, then what is chosen so far (the last one), then the question, a blank line between each.
  const parts = [above.slice(0, -1).filter(Boolean).join("\n"), above.at(-1), question].filter(Boolean);
  // Three choices or fewer: buttons to tap at once, when every label fits on one.
  const all = [...shown, ...others];
  if (all.length <= INTERACTIVE_LIMITS.maxButtons && all.every((r) => r.title.length <= INTERACTIVE_LIMITS.buttonTitleMaxLength)) {
    return reply(step, { kind: "buttons", body: parts.join("\n\n"), buttons: all.map((r) => ({ id: idOf(r.pick), title: r.title })) });
  }
  return reply(step, {
    kind: "list",
    body: parts.join("\n\n"),
    button_label: cut(button, INTERACTIVE_LIMITS.buttonTitleMaxLength),
    // Meta requires a title on every section once there is more than one.
    sections: others.length
      ? [
          { title: cut(button, INTERACTIVE_LIMITS.listRowTitleMaxLength), rows: shown.map(row) },
          { title: FLOW_TEXT[pick.lang].others, rows: others.map(row) },
        ]
      : [{ rows: shown.map(row) }],
  });
}
