import { describe, expect, it } from "vitest";

import type { InteractiveMessagePayload } from "@/lib/whatsapp/interactive";
import { BUTTON_LABELS, buttonsAsText, confirmedStart, expandTap, isAppointmentSummary, isSummary, optionsList, replyButtons } from "./buttons";
import type { ConverseStep } from "./conversation";
import type { ToolCall } from "./booking";

const step = (tool: string, result: object): ConverseStep => ({ call: { tool } as ToolCall, result: { ok: true, ...result } });
const times = ["10:00", "10:30", "11:00", "11:30", "12:00"];
const day = (date: string, stylist: string) => ({ date, stylist, times });
const SUMMARY = "Please check:\n\n*Service:* Consultation\n*Doctor:* Dr. A (Aluva)\n*Date:* Tuesday, 15 December\n*Time:* 11:00 am\n*Name:* Meera\n\nShall I book it?";

describe("replyButtons", () => {
  it("has labels WhatsApp accepts in every language", () => {
    for (const { chooseTime, chooseOption, moreOptions, options, ...sets } of Object.values(BUTTON_LABELS)) {
      // The menu's buttons: book, more options, done.
      for (const l of [options.book, moreOptions, options.done]) expect(l.length, l).toBeLessThanOrEqual(20);
      for (const l of [chooseTime, chooseOption]) expect(l.length, l).toBeLessThanOrEqual(20);
      for (const l of Object.values(options)) expect(l.length, l).toBeLessThanOrEqual(24);
      expect(new Set(Object.values(options)).size).toBe(9);
      for (const labels of Object.values(sets)) {
        expect(labels).toHaveLength(3);
        expect(new Set(labels).size).toBe(3);
        for (const l of labels) expect(l.length, l).toBeLessThanOrEqual(20);
      }
    }
  });

  it("puts yes / change / no under a summary, in the reply's language", () => {
    expect(replyButtons(SUMMARY, "book", [])).toMatchObject({ kind: "buttons", body: SUMMARY, buttons: [{ title: "Yes, book it" }, { title: "Change time" }, { title: "No, thanks" }] });
    expect(replyButtons("ഇത് ബുക്ക് ചെയ്യട്ടേ?", "book", [])).toMatchObject({ buttons: [{ title: "അതെ, ബുക്ക് ചെയ്യൂ" }, {}, {}] });
    expect(replyButtons("क्या बुक करूँ?", "book", [])).toMatchObject({ buttons: [{ title: "हाँ, बुक करें" }, {}, {}] });
  });

  it("lists the times found, at most ten, with every doctor in it", () => {
    const p = replyButtons("Here are the slots", "times", [step("find_times", { days: [day("2026-12-15", "Dr. A"), day("2026-12-15", "Dr. B"), day("2026-12-16", "Dr. C")] })]);
    if (p?.kind !== "list") throw new Error("expected a list");
    expect(p.sections.map((s) => s.rows.length)).toEqual([4, 3, 3]);
    expect(p.sections[1]).toMatchObject({ title: "Dr. B", rows: [{ id: "ai:slot|2026-12-15 10:00|Dr. B", title: "10:00 am, Tue 15 Dec", description: "Dr. B" }, {}, {}] });
  });

  it("heads each section with the day when there's only one doctor", () => {
    const p = replyButtons("Slots", "times", [step("find_times", { days: [day("2026-12-15", "Dr. A"), day("2026-12-16", "Dr. A")] })]);
    expect(p).toMatchObject({ kind: "list", sections: [{ title: "Tue 15 Dec" }, { title: "Wed 16 Dec" }] });
  });

  it("offers the menu after a booking whatever the model said, and the list when it forgot to say", () => {
    expect(replyButtons("Anything else?", undefined, [step("book", {})])).toMatchObject({
      kind: "buttons",
      buttons: [{ id: "ai:menu:book" }, { id: "ai:menu:more" }, { id: "ai:menu:done", title: "No, nothing else" }],
    });
    expect(replyButtons("10:00 am is free. Which time?", undefined, [step("find_times", { days: [day("2026-12-15", "Dr. A")] })])).toMatchObject({ kind: "list" });
  });

  it("offers every option in a list, in the reply's language", () => {
    const titles = (p: InteractiveMessagePayload | null) =>
      p?.kind === "list" ? p.sections.flatMap((s) => s.rows.map((r) => r.title)) : p?.kind === "buttons" ? p.buttons.map((b) => b.title) : null;
    const more = ["Our services", "Our doctors", "Opening hours", "No, nothing else"];
    // "No, nothing else" sits on the menu itself; the rest is behind "More options".
    expect(titles(replyButtons("Anything else?", "menu", []))).toEqual(["Book new appointment", "More options", "No, nothing else"]);
    expect(titles(optionsList("What next?", "more", "en"))).toEqual(["My appointments", "Reschedule", "Cancel appointment", ...more]);
    expect(titles(replyButtons("Keep, change or cancel it?", "manage", []))).toEqual(["Keep it", "Reschedule", "Cancel appointment", "Book new appointment", ...more]);
    expect(titles(replyButtons("മറ്റെന്തെങ്കിലും സഹായം വേണോ?", "menu", []))).toEqual(["പുതിയ ബുക്കിംഗ്", "മറ്റ് ഓപ്ഷനുകൾ", "ഇല്ല, ഒന്നും വേണ്ട"]);
    expect(titles(replyButtons("और कुछ?", "manage", []))).toHaveLength(8);
  });

  it("puts the right yes under a summary shown because the action was refused", () => {
    const refused = { ...step("cancel", {}), result: { ok: false as const, error: "Not cancelled yet" } };
    expect(replyButtons(SUMMARY, undefined, [refused])).toMatchObject({ buttons: [{ title: "Yes, cancel it" }, {}, {}] });
  });

  it("stays plain text for an ordinary answer, no times to list, or a reply too long for buttons", () => {
    expect(replyButtons("We open at 9.", undefined, [])).toBeNull();
    expect(replyButtons("Which time?", "times", [])).toBeNull();
    expect(replyButtons("x".repeat(1025), "book", [])).toBeNull();
  });

  it("writes the choices out when buttons can't be sent", () => {
    expect(buttonsAsText(replyButtons("Anything else?", "menu", [])!)).toBe("Anything else?\n\n• Book new appointment\n• More options\n• No, nothing else");
    const list = replyButtons("Slots", "times", [step("find_times", { days: [day("2026-12-15", "Dr. A")] })])!;
    expect(buttonsAsText(list)).toBe("Slots");
  });
});

describe("expandTap", () => {
  it("adds the doctor and exact start to a tapped time, and leaves the rest alone", () => {
    expect(expandTap("10:00 am, Tue 15 Dec", "ai:slot|2026-12-15 10:00|Dr. B")).toBe("10:00 am, Tue 15 Dec (Dr. B, 2026-12-15 10:00)");
    expect(expandTap("Yes, book it", "ai:book:1")).toBe("Yes, book it");
    expect(expandTap("hello", null)).toBe("hello");
  });
});

describe("isAppointmentSummary", () => {
  it("knows an appointment from opening hours and lists", () => {
    expect(isAppointmentSummary(SUMMARY)).toBe(true);
    expect(isAppointmentSummary(SUMMARY.replace("11:00 am", "11 am"))).toBe(true);
    expect(isAppointmentSummary("*സേവനം:* Consultation\n*ഡോക്ടർ:* Dr. A\n*തീയതി:* ഡിസംബർ 15\n*സമയം:* 2:30 pm")).toBe(true);
    expect(isAppointmentSummary("*Monday:* 10:00–20:00\n*Tuesday:* 10:00 am – 8:00 pm\n*Wednesday:* 10 am to 8 pm\n*Thursday:* 10:00 - 20:00\n*Sunday:* Closed")).toBe(false);
    expect(isAppointmentSummary("• Consultation: 20 min\n• Root canal: 90 min\n• Dental cleaning: 45 min")).toBe(false);
  });
});

describe("confirmedStart", () => {
  it("accepts the summary of exactly that day and time, however it's written", () => {
    expect(isSummary(SUMMARY)).toBe(true);
    expect(confirmedStart(SUMMARY, "2026-12-15 11:00")).toBe(true);
    expect(confirmedStart(SUMMARY.replace("11:00 am", "11 AM"), "2026-12-15 11:00")).toBe(true);
    expect(confirmedStart("*സേവനം:* Consultation\n*ഡോക്ടർ:* Dr. A\n*തീയതി:* ഡിസംബർ 15, ചൊവ്വാഴ്ച\n*സമയം:* 2.30 pm", "2026-12-15 14:30")).toBe(true);
    expect(confirmedStart("*सेवा:* Consultation\n*डॉक्टर:* Dr. A\n*तारीख:* १५ दिसंबर\n*समय:* ११:०० am", "2026-12-15 11:00")).toBe(true);
  });
  it("refuses another time, another day, a list of times or nothing", () => {
    expect(confirmedStart(SUMMARY, "2026-12-15 11:30")).toBe(false);
    expect(confirmedStart(SUMMARY, "2026-12-11 11:00")).toBe(false);
    expect(confirmedStart("*Dr. A – Aluva*\n• Tuesday, 15 December:\n    ◦ 10:30 am\n    ◦ 11:00 am\n    ◦ 11:30 am", "2026-12-15 11:00")).toBe(false);
    expect(confirmedStart("", "2026-12-15 11:00")).toBe(false);
  });
});
