// ============================================================
// AI assistant — tappable choices instead of typed ones.
//
// The model says WHICH choices fit its reply ("buttons" in the reply
// JSON); the labels and the times come from here, never from the model:
//   times  — a WhatsApp list of the free times just looked up
//   book / move / cancel — yes, change, no under a summary
//   manage — a list under an appointment shown: keep, move, cancel, more
//   menu   — buttons after something is done: book, more options, no thanks;
//            "More options" answers with the list of everything else
//
// A tap comes back through the webhook as an ordinary message whose text
// is the label, so typing still works and the model needs nothing new.
// A list row's label only has room for the time and day, so its id also
// carries the doctor and exact start; `expandTap` adds them for the model
// (two doctors can both be free at 10:00).
//
// Pure — no I/O. A payload WhatsApp wouldn't accept becomes null, and the
// runner then sends plain text: a reply is never lost over a button.
// ============================================================

import { INTERACTIVE_LIMITS } from "@/lib/whatsapp/meta-api";
import { validateInteractivePayload, type InteractiveListSection, type InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import type { ConverseStep } from "./conversation";

export const BUTTON_SETS = ["times", "book", "move", "cancel", "manage", "menu"] as const;
export type ButtonSet = (typeof BUTTON_SETS)[number];

export function isButtonSet(v: unknown): v is ButtonSet {
  return typeof v === "string" && (BUTTON_SETS as readonly string[]).includes(v);
}

export type Lang = "en" | "ml" | "hi";

/** The reply's script decides the labels; Manglish/Hinglish gets English ones. */
export function replyLang(text: string): Lang {
  if (/[\u0D00-\u0D7F]/.test(text)) return "ml";
  return /[\u0900-\u097F]/.test(text) ? "hi" : "en";
}

/** What can be picked from the options list. */
type OptionKey = "keep" | "book" | "mine" | "move" | "cancel" | "services" | "doctors" | "hours" | "done";

/**
 * Lists, not buttons: WhatsApp allows three buttons, and these offer more.
 * "Anything else?" is three buttons (`menuButtons`) so "No, nothing else"
 * is right there; its "More options" opens the `more` list.
 */
const OPTION_LISTS: Record<"manage" | "more", OptionKey[]> = {
  manage: ["keep", "move", "cancel", "book", "services", "doctors", "hours", "done"],
  more: ["mine", "move", "cancel", "services", "doctors", "hours", "done"],
};

interface Labels {
  book: string[];
  move: string[];
  cancel: string[];
  /** The buttons that open the lists. */
  chooseTime: string;
  chooseOption: string;
  /** The middle button of "Anything else?". */
  moreOptions: string;
  options: Record<OptionKey, string>;
}

/** Buttons: at most 3 per set, 20 characters each; options 24 (Meta's limits; checked in the tests). */
export const BUTTON_LABELS: Record<Lang, Labels> = {
  en: {
    book: ["Yes, book it", "Change time", "No, thanks"],
    move: ["Yes, move it", "Another time", "Keep it as it is"],
    cancel: ["Yes, cancel it", "Reschedule instead", "No, keep it"],
    chooseTime: "Choose a time",
    chooseOption: "Choose an option",
    moreOptions: "More options",
    options: {
      keep: "Keep it",
      book: "Book new appointment",
      mine: "My appointments",
      move: "Reschedule",
      cancel: "Cancel appointment",
      services: "Our services",
      doctors: "Our doctors",
      hours: "Opening hours",
      done: "No, nothing else",
    },
  },
  ml: {
    book: ["അതെ, ബുക്ക് ചെയ്യൂ", "സമയം മാറ്റണം", "വേണ്ട"],
    move: ["അതെ, മാറ്റൂ", "വേറെ സമയം", "മാറ്റേണ്ട"],
    cancel: ["അതെ, റദ്ദാക്കൂ", "സമയം മാറ്റണം", "റദ്ദാക്കേണ്ട"],
    chooseTime: "സമയം തിരഞ്ഞെടുക്കൂ",
    chooseOption: "തിരഞ്ഞെടുക്കൂ",
    moreOptions: "മറ്റ് ഓപ്ഷനുകൾ",
    options: {
      keep: "ഞാൻ വരും",
      book: "പുതിയ ബുക്കിംഗ്",
      mine: "എന്റെ ബുക്കിംഗ്",
      move: "സമയം മാറ്റണം",
      cancel: "റദ്ദാക്കണം",
      services: "സേവനങ്ങൾ",
      doctors: "ഡോക്ടർമാർ",
      hours: "പ്രവർത്തന സമയം",
      done: "ഇല്ല, ഒന്നും വേണ്ട",
    },
  },
  hi: {
    book: ["हाँ, बुक करें", "समय बदलें", "नहीं"],
    move: ["हाँ, बदलें", "दूसरा समय", "वही रहने दें"],
    cancel: ["हाँ, रद्द करें", "समय बदलें", "रद्द न करें"],
    chooseTime: "समय चुनें",
    chooseOption: "विकल्प चुनें",
    moreOptions: "और विकल्प",
    options: {
      keep: "मैं आऊँगा/आऊँगी",
      book: "नई बुकिंग",
      mine: "मेरी बुकिंग",
      move: "समय बदलें",
      cancel: "रद्द करें",
      services: "हमारी सेवाएँ",
      doctors: "हमारे डॉक्टर",
      hours: "खुलने का समय",
      done: "नहीं, बस इतना ही",
    },
  },
};

interface OfferedDay {
  date: string;
  stylist: string;
  times: string[];
}

/** The free times of the last action that returned any. */
function offeredDays(steps: readonly ConverseStep[]): OfferedDay[] {
  for (const { result } of [...steps].reverse()) {
    const days = (result as { days?: unknown }).days;
    if (Array.isArray(days) && days.length) return (days as OfferedDay[]).filter((d) => d.times?.length);
  }
  return [];
}

const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};

/** "Tue 15 Dec" in the reply's language. */
export function shortDay(date: string, lang: Lang): string {
  const locale = { en: "en-GB", ml: "ml-IN", hi: "hi-IN" }[lang];
  const parts = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).formatToParts(
    new Date(`${date}T12:00:00Z`),
  );
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? "";
  return `${p("weekday")} ${p("day")} ${p("month")}`;
}

const SLOT = "ai:slot|";
export const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

function timeSections(days: readonly OfferedDay[], lang: Lang): InteractiveListSection[] {
  // Ten rows in all: one from each day in turn, so no doctor or day is left out.
  const take = days.map(() => 0);
  let left: number = INTERACTIVE_LIMITS.maxListRowsTotal;
  for (let round = 0; left > 0 && days.some((d) => d.times.length > round); round++) {
    days.forEach((d, i) => {
      if (left > 0 && d.times.length > round) {
        take[i]++;
        left--;
      }
    });
  }
  // One doctor: the days tell the sections apart; several: the names do.
  const several = new Set(days.map((d) => d.stylist)).size > 1;
  return days
    .map((d, i) => ({
      title: cut(several && d.stylist ? d.stylist : shortDay(d.date, lang), INTERACTIVE_LIMITS.listRowTitleMaxLength),
      rows: d.times.slice(0, take[i]).map((time) => ({
        id: `${SLOT}${d.date} ${time}|${d.stylist}`.slice(0, 200),
        title: cut(`${clock(time)}, ${shortDay(d.date, lang)}`, INTERACTIVE_LIMITS.listRowTitleMaxLength),
        ...(d.stylist ? { description: cut(d.stylist, INTERACTIVE_LIMITS.listRowDescriptionMaxLength) } : {}),
      })),
    }))
    .filter((s) => s.rows.length);
}

/**
 * The language to answer a typed message in when the app writes the answer:
 * the message's own script; a word or two in English letters ("11 am",
 * "Arjun") keeps the language of the message it answers.
 */
export function customerLang(text: string, answering: string): Lang {
  const own = replyLang(text);
  return own === "en" && text.trim().split(/\s+/).length <= 3 ? replyLang(answering) : own;
}

/** What the model asked for, or what the turn's own actions make certain. */
function buttonSet(reply: string, asked: ButtonSet | undefined, steps: readonly ConverseStep[]): ButtonSet | null {
  const last = steps[steps.length - 1];
  if (last?.result.ok && (last.call.tool === "book" || last.call.tool === "reschedule")) return "menu";
  if (asked) return asked;
  if (isSummary(reply)) {
    // A summary sent because the action was refused until they say yes.
    if (!last || last.result.ok) return null;
    return last.call.tool === "book" || last.call.tool === "cancel" ? last.call.tool : last.call.tool === "reschedule" ? "move" : null;
  }
  // Times shown without saying so: still worth a list.
  return offeredDays(steps).some((d) => d.times.some((t) => reply.includes(clock(t)))) ? "times" : null;
}

/** "Choose an option": everything the customer can do next. */
export function optionsList(body: string, set: keyof typeof OPTION_LISTS, lang: Lang): InteractiveMessagePayload {
  const labels = BUTTON_LABELS[lang];
  return {
    kind: "list",
    body,
    button_label: labels.chooseOption,
    sections: [{ rows: OPTION_LISTS[set].map((key) => ({ id: `ai:${set}:${key}`, title: labels.options[key] })) }],
  };
}

/** "Anything else?": book, more options, or done; the reply to "More options" is the `more` list. */
export function menuButtons(body: string, lang: Lang): InteractiveMessagePayload {
  const labels = BUTTON_LABELS[lang];
  return {
    kind: "buttons",
    body,
    buttons: [
      { id: "ai:menu:book", title: labels.options.book },
      { id: "ai:menu:more", title: labels.moreOptions },
      { id: "ai:menu:done", title: labels.options.done },
    ],
  };
}

/** The reply as a WhatsApp button or list message; null → send it as text. */
export function replyButtons(reply: string, asked: ButtonSet | undefined, steps: readonly ConverseStep[]): InteractiveMessagePayload | null {
  const set = buttonSet(reply, asked, steps);
  if (!set) return null;
  const labels = BUTTON_LABELS[replyLang(reply)];
  let payload: InteractiveMessagePayload;
  if (set === "times") {
    payload = { kind: "list", body: reply, button_label: labels.chooseTime, sections: timeSections(offeredDays(steps), replyLang(reply)) };
  } else if (set === "menu") {
    payload = menuButtons(reply, replyLang(reply));
  } else if (set === "manage") {
    payload = optionsList(reply, set, replyLang(reply));
  } else {
    payload = { kind: "buttons", body: reply, buttons: labels[set].map((title, i) => ({ id: `ai:${set}:${i + 1}`, title })) };
  }
  return validateInteractivePayload(payload).ok ? payload : null;
}

/** The same message without buttons: the choices become bullet lines (times are already in the text). */
export function buttonsAsText(payload: InteractiveMessagePayload): string {
  const choices = payload.kind === "list" ? payload.sections.flatMap((x) => x.rows).filter((row) => !row.id.startsWith(SLOT)) : payload.buttons;
  return choices.length ? [payload.body, "", ...choices.map((c) => `• ${c.title}`)].join("\n") : payload.body;
}

/** A tapped time with its doctor and exact start, for the model; any other message unchanged. */
export function expandTap(text: string, replyId?: string | null): string {
  if (!replyId?.startsWith(SLOT)) return text;
  const [start, ...name] = replyId.slice(SLOT.length).split("|");
  const doctor = name.join("|");
  return `${text} (${[doctor, start].filter(Boolean).join(", ")})`;
}

// ------------------------------------------------------------
// "Ask before saving": was THIS time in a summary the customer just saw?
// ------------------------------------------------------------

/** Three or more "Label: value" lines. A list of times has none ("Tuesday:" has no value, "10:00" no label). */
export function isSummary(text: string): boolean {
  return (text.match(/^[ \t•◦*\-]*[^\n:\d]{1,40}:\*?[ \t]*\S/gmu) ?? []).length >= 3;
}

/**
 * A summary of an appointment: it also has a clock time. Opening hours
 * ("Monday: 10:00–20:00") and a price or service list have labelled lines
 * too, and a "cancel" typed after those must not cancel anything unseen.
 */
export function isAppointmentSummary(text: string): boolean {
  const range = /\d{1,2}(?:[:.]\d{2})?\s*(?:[ap]\.?m\.?)?\s*(?:–|—|-|to)\s*\d{1,2}(?:[:.]\d{2}|\s*[ap]\.?m)/i;
  const lines = asciiDigits(text).split("\n").filter((l) => !range.test(l)).join("\n");
  return isSummary(lines) && /\d{1,2}[:.]\d{2}(?!\d)|\d\s*[ap]\.?m|\d\s*(?:മണി|बजे)/i.test(lines);
}

/** The choices that ASK to cancel. The yes comes after, so these never cancel by themselves. */
const CANCEL_REQUESTS = new Set(Object.values(BUTTON_LABELS).map((l) => l.options.cancel));
export const isCancelRequest = (text: string) => CANCEL_REQUESTS.has(text.trim());

/** "No, nothing else": the customer is done, so the answer is a goodbye with nothing more to tap. */
const DONE = new Set(Object.values(BUTTON_LABELS).map((l) => l.options.done));
export const isDone = (text: string) => DONE.has(text.trim());

/** Malayalam and Devanagari digits as 0–9. */
const asciiDigits = (s: string) =>
  s.replace(/[\u0D66-\u0D6F]/g, (c) => String(c.charCodeAt(0) - 0x0d66)).replace(/[\u0966-\u096F]/g, (c) => String(c.charCodeAt(0) - 0x0966));

/**
 * Whether `shown` (the message the customer is answering) is a summary
 * naming the date and time of `start` ("YYYY-MM-DD HH:MM").
 */
export function confirmedStart(shown: string, start: string): boolean {
  const m = /^\d{4}-\d{2}-(\d{2})[ T](\d{1,2}):(\d{2})/.exec(start.trim());
  if (!m || !isSummary(shown)) return false;
  const [day, hour, minute] = [Number(m[1]), Number(m[2]), m[3]];
  const text = asciiDigits(shown);
  const times = [...text.matchAll(/(?<!\d)(\d{1,2})[:.](\d{2})(?!\d)/g)];
  const sameTime = times.length
    ? times.some((t) => Number(t[1]) % 12 === hour % 12 && t[2] === minute)
    : minute === "00" && new RegExp(`(?<!\\d)${hour % 12 || 12}(?!\\d)`).test(text);
  const withoutTimes = text.replace(/(?<!\d)\d{1,2}[:.]\d{2}(?!\d)/g, " ");
  return sameTime && new RegExp(`(?<!\\d)0?${day}(?!\\d)`).test(withoutTimes);
}
