import { describe, expect, it, vi } from "vitest";

import { parseBookingConfig } from "@/lib/booking/settings";
import type { Busy } from "@/lib/booking/slots";
import { validateInteractivePayload } from "@/lib/whatsapp/interactive";
import { runTool, type AiDeps, type OwnAppointment, type ToolCall } from "./booking";
import { confirmedStart, customerLang, isAppointmentSummary, isSummary, type Lang } from "./buttons";
import { converse } from "./conversation";
import { SKIPPED, answerTap, askedForNote, nextStep, noteFrom, noteInSummary, pickFromCall, readTap, type FlowContext, type FlowReply } from "./flow";
import { FLOW_TEXT } from "./flow-text";
import type { ChatTurn } from "./model";

const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const [CONSULT, CLEANING, ROOT] = [uuid(1), uuid(2), uuid(3)];
const [ALUVA, THRISSUR] = [uuid(11), uuid(12)];
const [ARJUN, KAVYA, ROHAN] = [uuid(21), uuid(22), uuid(23)];

/** Thu 17 Dec 2026, 21:00 in India. Open 10:00–20:00, Sunday closed, 14 days ahead. */
function clinic(over: Partial<AiDeps> = {}, busy: Busy[] = []) {
  const day = (open: boolean) => ({ open, start: "10:00", end: "20:00" });
  const own: OwnAppointment[] = [];
  const deps: AiDeps = {
    config: parseBookingConfig({
      timezone: "Asia/Kolkata",
      daysAhead: 14,
      slotMinutes: 30,
      minNoticeMinutes: 60,
      hours: { 0: day(false), 1: day(true), 2: day(true), 3: day(true), 4: day(true), 5: day(true), 6: day(true) },
    }),
    now: new Date("2026-12-17T15:30:00Z"),
    contactName: null,
    services: [
      { id: CONSULT, name: "Consultation", duration_min: 20, buffer_min: 5 },
      { id: CLEANING, name: "Dental cleaning", duration_min: 45, buffer_min: 10 },
      { id: ROOT, name: "Root canal", duration_min: 90, buffer_min: 15 },
    ],
    doctors: [
      { id: ARJUN, name: "Dr. Arjun Pillai", branch_id: ALUVA },
      { id: KAVYA, name: "Dr. Kavya Nair", branch_id: ALUVA },
      { id: ROHAN, name: "Dr. Rohan Mathew", branch_id: THRISSUR },
    ],
    branches: [
      { id: ALUVA, name: "Aluva" },
      { id: THRISSUR, name: "Thrissur" },
    ],
    // Only Rohan does root canals; everyone does the rest.
    doctorServices: [
      ...[ARJUN, KAVYA, ROHAN].flatMap((doctor_id) => [CONSULT, CLEANING].map((service_id) => ({ doctor_id, service_id }))),
      { doctor_id: ROHAN, service_id: ROOT },
    ],
    busy: async () => [...busy, ...own.filter((a) => a.status !== "cancelled").map((a) => ({ id: a.id, doctor_id: a.doctor_id, starts_at: a.starts_at, ends_at: a.ends_at }))],
    book: async (b) => {
      own.push({
        id: uuid(100 + own.length),
        service: b.serviceName,
        doctor_id: b.doctorId,
        branch_id: b.branchId,
        starts_at: b.startsAt.toISOString(),
        ends_at: b.endsAt.toISOString(),
        status: "scheduled",
      });
      return "ok";
    },
    own: {
      list: async () => own.map((a) => ({ ...a })),
      cancel: async () => "ok",
      move: async (id, to) => {
        Object.assign(own.find((a) => a.id === id)!, { starts_at: to.startsAt.toISOString(), ends_at: to.endsAt.toISOString(), doctor_id: to.doctorId });
        return "ok";
      },
    },
    ...over,
  };
  return { deps, own };
}

const ctx: FlowContext = { customerName: "Vigil", staff: "Doctor" };
const choices = (r: FlowReply | null) => (r?.payload?.kind === "list" ? r.payload.sections.flatMap((s) => s.rows) : (r?.payload?.buttons ?? []));
const titles = (r: FlowReply | null) => choices(r).map((c) => c.title);

/** Taps the choice with this title, as the webhook would report it. The reason for the visit is skipped unless `skip` is false. */
function tapper(deps: AiDeps, context = ctx) {
  const run = vi.fn((call: ToolCall) => runTool(deps, call));
  const tap = async (from: FlowReply | null, title: string, skip = true): Promise<FlowReply | null> => {
    const c = choices(from).find((x) => x.title === title);
    if (!c) throw new Error(`no "${title}" in ${titles(from).join(" | ")}`);
    const r = await answerTap(deps, c.id, "en", context, run);
    return skip && r?.step === "note" ? tap(r, "Skip", false) : r;
  };
  return { tap, run };
}
const start = (deps: AiDeps, lang: Lang = "en") => answerTap(deps, "ai:menu:book", lang, ctx, (c) => runTool(deps, c));

const call = (over: Partial<ToolCall>): ToolCall => ({ tool: "find_times", service: "", stylist: "", date: "", start: "", name: "", appointment: "", after: "", ...over });
const typed = (deps: AiDeps, over: Partial<ToolCall>, lang: Lang = "en", context = ctx) => {
  // The reason for the visit counts as skipped unless a test gives one ("" = not asked yet).
  const { pick, notes } = pickFromCall(deps, call({ note: SKIPPED, ...over }), lang);
  return nextStep(deps, pick, context, notes);
};

describe("booking by tapping", () => {
  it("asks service, branch, doctor, date and time, then books on yes", async () => {
    const { deps, own } = clinic();
    const { tap, run } = tapper(deps);
    let r = await start(deps);
    expect(r?.step).toBe("service");
    expect(titles(r)).toEqual(["Consultation", "Dental cleaning", "Root canal"]);

    r = await tap(r, "Dental cleaning");
    expect(r?.step).toBe("branch");
    expect(titles(r)).toEqual(["Aluva", "Thrissur"]);

    r = await tap(r, "Aluva");
    expect(r?.step).toBe("doctor");
    expect(titles(r)).toEqual(["Dr. Arjun Pillai", "Dr. Kavya Nair", "Any doctor", "Earliest available"]);

    r = await tap(r, "Dr. Arjun Pillai");
    expect(r?.step).toBe("date");
    expect(titles(r)).toEqual(["Fri 18 Dec", "Sat 19 Dec", "Mon 21 Dec", "Tue 22 Dec", "Wed 23 Dec", "Thu 24 Dec", "Fri 25 Dec", "Sat 26 Dec", "More dates", "Change doctor"]);

    r = await tap(r, "Mon 21 Dec");
    expect(r?.step).toBe("time");
    expect(titles(r)).toHaveLength(10);
    expect(titles(r).slice(0, 2)).toEqual(["10:00 – 10:30 am", "10:30 – 11:00 am"]);
    expect(titles(r).slice(-3)).toEqual(["Later times", "Change date", "Change doctor"]);

    r = await tap(r, "10:30 – 11:00 am");
    expect(r?.step).toBe("summary");
    expect(r?.text).toContain("*Doctor:* Dr. Arjun Pillai\n*Branch:* Aluva\n*Date:* Monday, 21 December\n*Time:* 10:30 am\n*Name:* Vigil");
    expect(own).toHaveLength(0);

    const yes = r;
    r = await tap(yes, "Yes, book it");
    expect(own).toMatchObject([{ service: "Dental cleaning", doctor_id: ARJUN, starts_at: "2026-12-21T05:00:00.000Z" }]);
    expect(r?.text).toContain("Booked ✅ Dental cleaning with Dr. Arjun Pillai");
    expect(titles(r)).toContain("No, nothing else");

    // A second tap on the same button books nothing more.
    r = await tap(yes, "Yes, book it");
    expect(r?.text).toContain("already have this appointment");
    expect(own).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("skips the branch and doctor when only one can do it", async () => {
    const { deps } = clinic();
    const r = await tapper(deps).tap(await start(deps), "Root canal");
    expect(r?.step).toBe("date");
    expect(r?.text).toContain("Dr. Rohan Mathew – Thrissur");
    expect(titles(r)).not.toContain("Change doctor");
  });

  it("pages through later dates and times and back", async () => {
    const { deps } = clinic();
    const { tap } = tapper(deps);
    const dates = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai" });
    const more = await tap(dates, "More dates");
    expect(titles(more)).toEqual(["Mon 28 Dec", "Tue 29 Dec", "Wed 30 Dec", "Earlier dates", "Change doctor"]);
    expect(titles(await tap(more, "Earlier dates"))).toEqual(titles(dates));

    const seen: string[] = [];
    let r = await tap(dates, "Fri 18 Dec");
    for (let i = 0; i < 6; i++) {
      seen.push(...titles(r).filter((x) => /[ap]m$/.test(x)));
      if (!titles(r).includes("Later times")) break;
      r = await tap(r, "Later times");
    }
    expect(seen).toHaveLength(20); // 10:00 … 7:30 pm, each once
    expect(new Set(seen).size).toBe(20);
  });

  it("changes the date or the doctor from the time list, and the time from the summary", async () => {
    const { deps } = clinic();
    const { tap } = tapper(deps);
    const times = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21" });
    expect((await tap(times, "Change date"))?.step).toBe("date");
    const doctors = await tap(times, "Change doctor");
    expect(doctors?.step).toBe("doctor");
    expect(titles(doctors)).toContain("Dr. Kavya Nair");
    expect((await tap(doctors, "Dr. Kavya Nair"))?.text).toContain("Dr. Kavya Nair");
    const again = await tap(await tap(times, "11:00 – 11:30 am"), "Change time");
    expect(again).toMatchObject({ step: "time", text: expect.stringContaining("Monday, 21 December") });
  });

  it("finds the earliest time, and books 'any doctor' with a real one", async () => {
    // Arjun is busy on Friday until 13:00, Kavya until 11:00.
    const { deps, own } = clinic({}, [
      { doctor_id: ARJUN, starts_at: "2026-12-18T04:30:00Z", ends_at: "2026-12-18T07:30:00Z" },
      { doctor_id: KAVYA, starts_at: "2026-12-18T04:30:00Z", ends_at: "2026-12-18T05:30:00Z" },
    ]);
    const { tap } = tapper(deps);
    const doctors = await typed(deps, { service: "Consultation", branch: "Aluva" });
    expect((await tap(doctors, "Earliest available"))?.text).toContain("*Doctor:* Dr. Kavya Nair\n*Branch:* Aluva\n*Date:* Friday, 18 December\n*Time:* 11:05 am");
    let r = await tap(doctors, "Any doctor");
    r = await tap(r, "Fri 18 Dec");
    r = await tap(r, "11:05 – 11:35 am");
    expect(r?.text).toContain("Dr. Kavya Nair");
    await tap(r, "Yes, book it");
    expect(own[0].doctor_id).toBe(KAVYA);
  });

  it("says so and shows other times when the time went meanwhile", async () => {
    const busy: Busy[] = [];
    const { deps, own } = clinic({}, busy);
    const { tap } = tapper(deps);
    const summary = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", time: "11:00" });
    busy.push({ doctor_id: ARJUN, starts_at: "2026-12-21T05:30:00Z", ends_at: "2026-12-21T05:50:00Z" });
    const r = await tap(summary, "Yes, book it");
    expect(own).toHaveLength(0);
    expect(r?.step).toBe("time");
    expect(r?.text).toContain("11:00 am isn't available on Monday, 21 December.");
  });

  it("books nothing on no", async () => {
    const { deps, own } = clinic();
    const { tap, run } = tapper(deps);
    const summary = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", time: "11:00" });
    expect((await tap(summary, "No, thanks"))?.text).toContain("haven't booked anything");
    expect(run).not.toHaveBeenCalled();
    expect(own).toHaveLength(0);
  });

  it("leaves other messages to the model", async () => {
    const { deps } = clinic();
    for (const id of [null, "bk:book", "ai:book:1", "ai:menu:hours", "ai:more:hours", "ai:more:mine", "ai:slot|2026-12-21 10:00|Dr. A"]) {
      expect(await answerTap(deps, id, "en", ctx, (c) => runTool(deps, c))).toBeNull();
    }
    expect(readTap("ai:f|l=xx|s=zzz")).toMatchObject({ lang: "en", service: "zzz" });
  });
});

describe("anything else?", () => {
  it("has \"No, nothing else\" as its own button, and everything else behind \"More options\"", async () => {
    const { deps } = clinic();
    const { tap } = tapper(deps);
    const none = await answerTap(deps, "ai:menu:move", "en", ctx, (c) => runTool(deps, c));
    expect(none?.payload).toMatchObject({ kind: "buttons" });
    expect(titles(none)).toEqual(["Book new appointment", "More options", "No, nothing else"]);
    const more = await tap(none, "More options");
    expect(more?.payload).toMatchObject({ kind: "list", body: "What would you like to do?" });
    expect(titles(more)).toEqual(["My appointments", "Reschedule", "Cancel appointment", "Our services", "Our doctors", "Opening hours", "No, nothing else"]);
    expect((await tap(more, "No, nothing else"))?.text).toContain("Have a great day");
    expect((await tap(none, "No, nothing else"))?.payload).toBeNull();
  });
});

describe("booking by message", () => {
  it("goes straight to the summary when everything is said", async () => {
    const { deps } = clinic();
    const r = await typed(deps, { service: "Dental cleaning", stylist: "Dr. Arjun Pillai", date: "2026-12-22", time: "11:00" });
    expect(r?.step).toBe("summary");
    expect(confirmedStart(r!.text, "2026-12-22 11:00")).toBe(true);
  });

  it("continues from whatever is missing", async () => {
    const { deps } = clinic();
    const step = async (over: Partial<ToolCall>) => (await typed(deps, over))?.step;
    expect(await step({})).toBe("service");
    expect(await step({ stylist: "Dr. Arjun Pillai", date: "2026-12-22", time: "11:00" })).toBe("service");
    expect(await step({ service: "Consultation" })).toBe("branch");
    expect(await step({ service: "Consultation", branch: "Aluva" })).toBe("doctor");
    expect(await step({ service: "Consultation", stylist: "Dr. Arjun Pillai" })).toBe("date");
    expect(await step({ service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-22" })).toBe("time");
  });

  it("keeps the day and time already said while asking the rest", async () => {
    const { deps } = clinic();
    const { tap } = tapper(deps);
    let r = await typed(deps, { date: "2026-12-22", time: "11:00" });
    for (const title of ["Consultation", "Aluva", "Dr. Kavya Nair"]) r = await tap(r, title);
    expect(r?.step).toBe("summary");
    expect(r?.text).toContain("*Date:* Tuesday, 22 December\n*Time:* 11:00 am");
  });

  it("offers only the doctors free at the time they asked for", async () => {
    const { deps } = clinic({}, [{ doctor_id: ARJUN, starts_at: "2026-12-22T05:30:00Z", ends_at: "2026-12-22T06:00:00Z" }]);
    const r = await typed(deps, { service: "Consultation", branch: "Aluva", date: "2026-12-22", time: "11:00" });
    expect(r?.text).toContain("*Doctor:* Dr. Kavya Nair");
  });

  it("starts the times at the part of the day they named", async () => {
    const { deps } = clinic();
    const r = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-22", after: "16:00" });
    expect(titles(r)[0]).toBe("4:00 – 4:30 pm");
    expect(titles(r)).toContain("Earlier times");
    // … also when the date is only chosen afterwards.
    const dates = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", after: "16:00" });
    expect(titles(await tapper(deps).tap(dates, "Tue 22 Dec"))[0]).toBe("4:00 – 4:30 pm");
  });

  it("explains a closed, past, too distant or full day, and asks for another", async () => {
    const { deps } = clinic({}, [{ doctor_id: ARJUN, starts_at: "2026-12-22T04:00:00Z", ends_at: "2026-12-22T15:00:00Z" }]);
    const on = async (date: string) => typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date });
    for (const [date, text] of [
      ["2026-12-20", "We're closed on Sunday, 20 December."],
      ["2026-12-10", "Thursday, 10 December has already passed."],
      ["2027-02-01", "We take bookings only up to Wednesday, 30 December."],
      ["2026-12-22", "There are no free times on Tuesday, 22 December."],
    ]) {
      const r = await on(date);
      expect(r?.step).toBe("date");
      expect(r?.text).toContain(text);
    }
  });

  it("offers others when the doctor is full for two weeks or doesn't do the service", async () => {
    const { deps } = clinic({}, [{ doctor_id: ARJUN, starts_at: "2026-12-17T00:00:00Z", ends_at: "2027-01-05T00:00:00Z" }]);
    const full = await typed(deps, { service: "Consultation", branch: "Aluva", stylist: "Dr. Arjun Pillai" });
    expect(full?.text).toContain("Dr. Arjun Pillai has no free dates in the next 14 days.");
    expect(full?.text).toContain("Dr. Kavya Nair");
    const cannot = await typed(deps, { service: "Root canal", stylist: "Dr. Kavya Nair" });
    expect(cannot?.text).toContain("Dr. Kavya Nair doesn't do Root canal.");
    expect(cannot?.text).toContain("Dr. Rohan Mathew");
  });

  it("says plainly when nobody is free at all", async () => {
    const all = [ARJUN, KAVYA, ROHAN].map((doctor_id) => ({ doctor_id, starts_at: "2026-12-17T00:00:00Z", ends_at: "2027-01-05T00:00:00Z" }));
    const { deps } = clinic({}, all);
    expect((await typed(deps, { service: "Consultation" }))?.text).toContain("no free times for Consultation in the next 14 days");
  });

  it("asks a new customer's name before the summary, and shows the one they give", async () => {
    const { deps } = clinic();
    const nobody = { ...ctx, customerName: null };
    const all = { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-22", time: "11:00" };
    const r = await typed(deps, all, "en", nobody);
    expect(r).toMatchObject({ step: "name", payload: null });
    expect(isSummary(r!.text)).toBe(false);
    const summary = await typed(deps, { ...all, name: "Meera | Nair" }, "en", nobody);
    expect(summary?.text).toContain("*Name:* Meera");
    expect(readTap(choices(summary)[0].id)?.name).toBe("Meera   Nair");
  });

  it("works without branches or doctors", async () => {
    const { deps, own } = clinic({ doctors: [], branches: [], doctorServices: [] });
    const { tap } = tapper(deps);
    let r = await typed(deps, { service: "Consultation" });
    expect(r?.step).toBe("date");
    r = await tap(await tap(r, "Fri 18 Dec"), "10:30 – 11:00 am");
    expect(r?.text).not.toContain("*Doctor:*");
    await tap(r, "Yes, book it");
    expect(own).toHaveLength(1);
  });
});

describe("the reason for the visit", () => {
  const all = { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", time: "11:00" };

  it("is asked after the time, with one Skip button, and goes on the summary and the booking", async () => {
    const { deps, own } = clinic();
    const { tap, run } = tapper(deps);
    const r = await typed(deps, { ...all, note: "" });
    expect(r?.step).toBe("note");
    expect(r?.payload).toMatchObject({ kind: "buttons" });
    expect(titles(r)).toEqual(["Skip"]);
    expect(r?.text).toContain("reason for your visit");
    expect(isSummary(r!.text)).toBe(false);

    // Typed: read back from the message's own button, no model needed.
    const asked = askedForNote(r!.payload)!;
    expect(asked).toMatchObject({ date: "2026-12-21", time: "11:00", note: undefined });
    const summary = await nextStep(deps, { ...asked, note: noteFrom("  Tooth   pain ") }, ctx);
    expect(summary?.step).toBe("summary");
    expect(summary?.text).toContain("*Name:* Vigil\n*Reason:* Tooth pain");
    expect(noteInSummary(summary!.text)).toBe("Tooth pain");
    await tap(summary, "Yes, book it");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ tool: "book", note: "Tooth pain" }));
    expect(own).toHaveLength(1);
  });

  it("is left out when skipped, by the button or in words", async () => {
    const { deps } = clinic();
    const { tap, run } = tapper(deps);
    const summary = await tap(await typed(deps, { ...all, note: "" }), "Skip", false);
    expect(summary?.step).toBe("summary");
    expect(summary?.text).not.toContain("*Reason:*");
    await tap(summary, "Yes, book it");
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ note: "" }));
    for (const no of ["skip", "No.", "ഇല്ല", "വേണ്ട", "nahi", "", "  "]) expect(noteFrom(no), no).toBe(SKIPPED);
    expect(noteFrom("x".repeat(100))).toHaveLength(60);
  });

  it("is not asked when moving an appointment, and other messages aren't taken for it", async () => {
    const { deps } = clinic();
    expect(askedForNote(null)).toBeNull();
    expect(askedForNote({ kind: "buttons", buttons: [{ id: "ai:menu:book" }] })).toBeNull();
    const summary = await typed(deps, all);
    expect(askedForNote(summary!.payload)).toBeNull();
    expect(noteInSummary("Please check:\n\n*Service:* Consultation")).toBe("");
  });
});

describe("times and short lists", () => {
  it("shows times as ranges with the part of the day, and says the time may move", async () => {
    const { deps } = clinic();
    const r = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", after: "11:30" });
    expect(titles(r).slice(0, 2)).toEqual(["11:30 am – 12:00 pm", "12:00 – 12:30 pm"]);
    expect(choices(r).slice(0, 2).map((c) => ("description" in c ? c.description : ""))).toEqual(["Morning", "Afternoon"]);
    expect(r?.text).toContain("may move by up to 15 minutes");
    const summary = await typed(deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", time: "16:00" });
    expect(summary?.text).toContain("*Time:* 4:00 pm\n");
    expect(summary?.text).toContain("may move by up to 15 minutes");
    expect(confirmedStart(summary!.text, "2026-12-21 16:00")).toBe(true);
  });

  it("sends two or three choices as buttons, more as a list", async () => {
    const { deps } = clinic();
    const branches = await typed(deps, { service: "Consultation" });
    expect(branches?.payload).toMatchObject({ kind: "buttons" });
    expect(titles(branches)).toEqual(["Aluva", "Thrissur"]);
    expect((await typed(deps, { service: "Consultation", branch: "Aluva" }))?.payload).toMatchObject({ kind: "list" });
  });
});

describe("rescheduling", () => {
  const booked = async () => {
    const c = clinic();
    const t = tapper(c.deps);
    await t.tap(await typed(c.deps, { service: "Consultation", stylist: "Dr. Arjun Pillai", date: "2026-12-21", time: "11:00" }), "Yes, book it");
    return { ...c, ...t };
  };

  it("starts at the date with the same doctor, then moves on yes", async () => {
    const { deps, own, tap, run } = await booked();
    let r = await answerTap(deps, "ai:menu:move", "en", ctx, run);
    expect(r).toMatchObject({ step: "date", text: expect.stringContaining("Dr. Arjun Pillai") });
    r = await tap(await tap(r, "Tue 22 Dec"), "10:00 – 10:30 am");
    expect(r?.text).toContain("*Was:* Monday, 21 December, 11:00 am");
    expect(titles(r)).toEqual(["Yes, move it", "Another time", "Keep it as it is"]);
    expect((await tap(r, "Keep it as it is"))?.text).toContain("stays as it is");
    const done = await tap(r, "Yes, move it");
    expect(own).toMatchObject([{ doctor_id: ARJUN, starts_at: "2026-12-22T04:30:00.000Z" }]);
    expect(done?.text).toContain("now on Tuesday, 22 December, 10:00 am with Dr. Arjun Pillai");
    // A "cancel" typed after this must still show the summary first.
    expect(isAppointmentSummary(done!.text)).toBe(false);
  });

  it("can change the doctor, and its own old time doesn't block it", async () => {
    const { deps, own, tap, run } = await booked();
    const dates = await answerTap(deps, "ai:manage:move", "en", ctx, run);
    expect(titles(await tap(dates, "Mon 21 Dec"))).toContain("11:00 – 11:30 am");
    let r = await tap(await tap(dates, "Change doctor"), "Dr. Rohan Mathew");
    r = await tap(await tap(r, "Mon 21 Dec"), "11:00 – 11:30 am");
    await tap(r, "Yes, move it");
    expect(own).toMatchObject([{ doctor_id: ROHAN }]);
  });

  it("asks which one when there are several, and says so when there are none", async () => {
    const { deps, tap, run } = await booked();
    await tap(await typed(deps, { service: "Root canal", date: "2026-12-23", time: "10:00" }), "Yes, book it");
    const r = await answerTap(deps, "ai:menu:move", "en", ctx, run);
    expect(titles(r)).toEqual(["Mon 21 Dec, 11:00 am", "Wed 23 Dec, 10:00 am"]);
    expect((await tap(r, "Wed 23 Dec, 10:00 am"))?.text).toContain("Root canal");
    const none = clinic();
    expect((await answerTap(none.deps, "ai:menu:move", "en", ctx, run))?.text).toContain("don't have any upcoming");
  });
});

describe("what WhatsApp and the confirmation check need", () => {
  it("has texts within Meta's limits in every language", () => {
    for (const t of Object.values(FLOW_TEXT)) {
      for (const s of [t.chooseService, t.chooseBranch, t.chooseDoctor("Doctor"), t.chooseDate, t.chooseOne]) expect(s.length, s).toBeLessThanOrEqual(20);
      for (const s of [t.anyDoctor("Doctor"), t.soonest, t.changeDoctor("Doctor"), t.changeDate, t.moreDates, t.firstDates, t.moreTimes, t.firstTimes, t.more, t.back, t.others])
        expect(s.length, s).toBeLessThanOrEqual(24);
    }
  });

  it("sends only valid lists, and only summaries look like summaries, whatever is tapped", async () => {
    for (const lang of ["en", "ml", "hi"] as const) {
      const { deps } = clinic();
      const run = (c: ToolCall) => runTool(deps, c);
      let r = await start(deps, lang);
      let reached = 0;
      for (let i = 0; i < 120; i++) {
        expect(r, lang).not.toBeNull();
        const options = choices(r);
        expect(r!.payload && validateInteractivePayload(r!.payload)).toEqual({ ok: true });
        for (const o of options) expect(o.id.length).toBeLessThanOrEqual(200);
        expect(isAppointmentSummary(r!.text)).toBe(r!.step === "summary");
        if (r!.step === "summary") {
          reached++;
          const p = readTap(options[0].id)!;
          expect(confirmedStart(r!.text, `${p.date} ${p.time}`), r!.text).toBe(true);
          r = await start(deps, lang);
        } else if (r!.step === "done") r = await start(deps, lang);
        else r = await answerTap(deps, options[(i * 7 + (i >> 2)) % options.length].id, lang, ctx, run);
      }
      expect(reached).toBeGreaterThan(5);
    }
  }, 60_000);

  it("keeps the conversation's language for a word or two", () => {
    expect(customerLang("11 am", "ഏത് സമയമാണ് സൗകര്യം?")).toBe("ml");
    expect(customerLang("I want to book a cleaning please", "ഏത് സമയമാണ് സൗകര്യം?")).toBe("en");
    expect(customerLang("നാളെ", "Which date?")).toBe("ml");
  });
});

describe("the model's part", () => {
  const say = (...answers: string[]) => vi.fn(async (_: ChatTurn[]) => answers.shift() ?? "");

  it("sends the next step with one model call, and the action never runs", async () => {
    const { deps } = clinic();
    const ask = say('{"action":"find_times","service":"Consultation","stylist":"Dr. Arjun Pillai"}');
    const run = vi.fn();
    const out = await converse({ ask, run, guide: (c) => typed(deps, c), turns: [{ role: "user", content: "consultation with Arjun" }] });
    expect(out.flow?.step).toBe("date");
    expect(out.decision).toMatchObject({ reply: out.flow!.text, handoff: false });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("turns a booking nobody has seen into its summary, and books on a typed yes", async () => {
    const { deps, own } = clinic();
    const book = '{"action":"book","service":"Consultation","stylist":"Dr. Arjun Pillai","start":"2026-12-21 11:00"}';
    const turns: ChatTurn[] = [{ role: "user", content: "just book it" }];
    const first = await converse({ ask: say(book), run: (c) => runTool(deps, c), guide: (c) => typed(deps, c), turns });
    expect(first.flow?.step).toBe("summary");
    expect(own).toHaveLength(0);
    await converse({
      ask: say(book, '{"reply":"Booked!","handoff":false}'),
      run: (c) => runTool(deps, c),
      guide: (c) => typed(deps, c),
      lastShown: first.flow!.text,
      turns: [{ role: "user", content: "just book it" }, { role: "assistant", content: first.flow!.text }, { role: "user", content: "yes" }],
    });
    expect(own).toHaveLength(1);
  });

  it("lets the action run when the steps can't help", async () => {
    const run = vi.fn(async () => ({ ok: true as const }));
    const out = await converse({ ask: say('{"action":"find_times"}', '{"reply":"Hi","handoff":false}'), run, guide: async () => null, turns: [{ role: "user", content: "hi" }] });
    expect(run).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ decision: { reply: "Hi" } });
  });
});
