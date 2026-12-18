import { describe, expect, it } from "vitest";
import { parseBookingConfig } from "@/lib/booking/settings";
import type { Busy } from "@/lib/booking/slots";
import { runTool, type AiDeps, type OwnAppointment } from "./booking";
import { converse } from "./conversation";
import { buildSystemPrompt, type ChatTurn } from "./model";

/**
 * Full multi-turn scenario tests for the AI chat assistant:
 *   - Booking (English, Malayalam script, Manglish, different detail orders, busy conflict)
 *   - Rescheduling (same doctor, "any" doctor, Malayalam)
 *   - Cancelling (English, Malayalam, multiple appointments)
 *   - Reminders (checking upcoming appointment as a reminder, confirming from a reminder in English & Malayalam)
 */

function createClinicFixture(initialOwn: OwnAppointment[] = [], initialBusy: Busy[] = []) {
  const config = parseBookingConfig({
    timezone: "Asia/Kolkata",
    daysAhead: 14,
    slotIntervalMin: 30,
    minNoticeHours: 0,
    hours: {
      "0": { open: false, start: "09:00", end: "18:00" },
      "1": { open: true, start: "09:00", end: "18:00" },
      "2": { open: true, start: "09:00", end: "18:00" },
      "3": { open: true, start: "09:00", end: "18:00" },
      "4": { open: true, start: "09:00", end: "18:00" },
      "5": { open: true, start: "09:00", end: "18:00" },
      "6": { open: true, start: "09:00", end: "18:00" },
    },
  });

  const doctors = [
    { id: "d1", name: "Dr. Anjali Menon", branch_id: "b1" },
    { id: "d2", name: "Dr. Rahul Nair", branch_id: "b2" },
  ];
  const services = [
    { id: "s1", name: "Consultation", duration_min: 30, buffer_min: 0 },
    { id: "s2", name: "Dental Cleaning", duration_min: 60, buffer_min: 0 },
  ];

  const ownList: OwnAppointment[] = initialOwn.map((a) => ({ ...a }));
  const busyList: Busy[] = initialBusy.map((b) => ({ ...b }));
  let seq = 1;

  const deps: AiDeps = {
    config,
    now: new Date("2025-11-24T04:00:00Z"), // Mon 24 Nov 2025, 09:30 IST
    contactName: null,
    doctors,
    services,
    doctorServices: [
      { doctor_id: "d1", service_id: "s1" },
      { doctor_id: "d1", service_id: "s2" },
      { doctor_id: "d2", service_id: "s1" },
      { doctor_id: "d2", service_id: "s2" },
    ],
    busy: async () => [
      ...busyList,
      ...ownList
        .filter((a) => a.status === "scheduled" || a.status === "confirmed")
        .map((a) => ({ id: a.id, doctor_id: a.doctor_id, starts_at: a.starts_at, ends_at: a.ends_at })),
    ],
    book: async (input) => {
      const id = `appt-${seq++}`;
      ownList.push({
        id,
        service: input.serviceName,
        doctor_id: input.doctorId,
        branch_id: input.branchId,
        starts_at: input.startsAt.toISOString(),
        ends_at: input.endsAt.toISOString(),
        status: "scheduled",
      });
      return "ok";
    },
    own: {
      list: async () => ownList.map((a) => ({ ...a })),
      confirm: async (id) => {
        const row = ownList.find((a) => a.id === id && a.status === "scheduled");
        if (!row) {
          const already = ownList.find((a) => a.id === id && a.status === "confirmed");
          return already ? "already" : "gone";
        }
        row.status = "confirmed";
        return "ok";
      },
      cancel: async (id) => {
        const row = ownList.find((a) => a.id === id && (a.status === "scheduled" || a.status === "confirmed"));
        if (!row) return "gone";
        row.status = "cancelled";
        return "ok";
      },
      move: async (id, to) => {
        const row = ownList.find((a) => a.id === id && (a.status === "scheduled" || a.status === "confirmed"));
        if (!row) return "gone";
        row.starts_at = to.startsAt.toISOString();
        row.ends_at = to.endsAt.toISOString();
        row.doctor_id = to.doctorId;
        row.branch_id = to.branchId;
        return "ok";
      },
    },
  };

  return { deps, ownList };
}

/** The summary a customer says yes to; converse() books or moves nothing without it. */
const summary = (date: string, time: string): ChatTurn => ({
  role: "assistant",
  content: `Please check your appointment:\n\n*Service:* Consultation\n*Doctor:* Dr. X\n*Date:* ${date}\n*Time:* ${time}\n\nShall I book it?`,
});

function scriptedModel(responses: string[]) {
  const queue = [...responses];
  return async (_turns: ChatTurn[]) => queue.shift() ?? '{"reply":"Done","handoff":false}';
}

describe("AI chat assistant — multi-scenario & multi-order tests", () => {
  it("books an appointment in English (standard order: service -> date -> time -> confirm)", async () => {
    const { deps, ownList } = createClinicFixture();
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    // Turn 1: customer asks for Consultation tomorrow morning
    const t1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"any","date":"2025-11-25","after":"09:00"}',
        '{"reply":"We have 9:00 am, 9:30 am, or 10:00 am with Dr. Anjali Menon on Tue 25 Nov. Which time works and what is your name?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "I need a Consultation tomorrow morning." }],
      run,
    });
    expect(t1.decision.handoff).toBe(false);
    expect(t1.steps[0].result).toMatchObject({ ok: true });

    // Turn 2: customer confirms 10:00 am and gives name
    const t2 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Consultation","stylist":"Dr. Anjali Menon","start":"2025-11-25 10:00","name":"Arjun"}',
        '{"reply":"Your Consultation with Dr. Anjali Menon on Tue 25 Nov at 10:00 am is booked, Arjun!","handoff":false}',
      ]),
      turns: [
        { role: "user", content: "I need a Consultation tomorrow morning." },
        { role: "assistant", content: t1.decision.reply },
        { role: "user", content: "10 am please, my name is Arjun." },
        summary("Tuesday, 25 November", "10:00 am"),
        { role: "user", content: "yes" },
      ],
      run,
    });
    expect(t2.decision.handoff).toBe(false);
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Consultation", doctor_id: "d1", status: "scheduled" });
  });

  it("books an appointment when details arrive in reverse order (time & doctor first, then service)", async () => {
    const { deps, ownList } = createClinicFixture();
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const t1 = await converse({
      ask: scriptedModel([
        '{"reply":"Sure! Which service would you like to book with Dr. Rahul Nair at 4:00 pm tomorrow?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "Can I see Dr. Rahul Nair at 4 pm tomorrow?" }],
      run,
    });
    expect(t1.decision.handoff).toBe(false);

    const t2 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Dental Cleaning","stylist":"Dr. Rahul Nair","date":"2025-11-25","after":"15:00"}',
        '{"reply":"Dr. Rahul Nair is free at 4:00 pm on Tue 25 Nov for Dental Cleaning. Shall I confirm it?","handoff":false}',
      ]),
      turns: [
        { role: "user", content: "Can I see Dr. Rahul Nair at 4 pm tomorrow?" },
        { role: "assistant", content: t1.decision.reply },
        { role: "user", content: "Dental Cleaning, name is Priya" },
      ],
      run,
    });
    expect(t2.steps[0].result).toMatchObject({ ok: true });

    const t3 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Dental Cleaning","stylist":"Dr. Rahul Nair","start":"2025-11-25 16:00","name":"Priya"}',
        '{"reply":"Booked Dental Cleaning with Dr. Rahul Nair for Tue 25 Nov at 4:00 pm.","handoff":false}',
      ]),
      turns: [{ role: "user", content: "Dental Cleaning, name is Priya" }, summary("Tuesday, 25 November", "4:00 pm"), { role: "user", content: "Yes, confirm" }],
      run,
    });
    expect(t3.decision.handoff).toBe(false);
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Dental Cleaning", doctor_id: "d2" });
  });

  it("books an appointment in Malayalam script and Manglish, handling a busy slot", async () => {
    // Dr. Anjali is busy at 10:00 IST (04:30Z) on 2025-11-25
    const { deps, ownList } = createClinicFixture([], [
      { id: "busy-1", doctor_id: "d1", starts_at: "2025-11-25T04:30:00Z", ends_at: "2025-11-25T05:00:00Z" },
    ]);
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    // Malayalam script request: book at 10am with Dr. Anjali -> 10:00 is busy, offers 10:30
    const t1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Anjali Menon","date":"2025-11-25","after":"09:00"}',
        '{"reply":"നാളെ രാവിലെ 10:00 am ലഭ്യമല്ല. Dr. Anjali Menon-ന്റെ കൂടെ 9:30 am അല്ലെങ്കിൽ 10:30 am ലഭ്യമാണ്. ഏത് സമയം ബുക്ക് ചെയ്യണം?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "നാളെ രാവിലെ 10 മണിക്ക് ഡോ. അഞ്ജലിയെ കാണാൻ Consultation ബുക്ക് ചെയ്യണം" }],
      run,
    });
    expect(t1.decision.handoff).toBe(false);
    expect(t1.decision.reply).toContain("10:30 am");

    // Manglish confirmation: "10:30 mathi, peru Kiran"
    const t2 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Consultation","stylist":"Dr. Anjali Menon","start":"2025-11-25 10:30","name":"Kiran"}',
        '{"reply":"Kiran, naale 10:30 am-nu Dr. Anjali Menon-ude koode Consultation book cheythittundu.","handoff":false}',
      ]),
      turns: [{ role: "user", content: "10:30 mathi, peru Kiran" }, summary("Tuesday, 25 November", "10:30 am"), { role: "user", content: "seri" }],
      run,
    });
    expect(t2.decision.handoff).toBe(false);
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Consultation", doctor_id: "d1" });
  });

  it("reschedules an appointment in one turn (lookup -> find_times -> reschedule) in English and Malayalam", async () => {
    const existing: OwnAppointment = {
      id: "aaaa1111-0000-0000-0000-000000000001",
      service: "Consultation",
      doctor_id: "d1",
      branch_id: "b1",
      starts_at: "2025-11-25T04:30:00Z", // Tue 25 Nov 10:00 IST
      ends_at: "2025-11-25T05:00:00Z",
      status: "scheduled",
    };
    const { deps, ownList } = createClinicFixture([existing]);
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const out = await converse({
      ask: scriptedModel([
        '{"action":"my_appointments"}',
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Anjali Menon","date":"2025-11-26","after":"14:00","appointment":"aaaa1111"}',
        '{"action":"reschedule","appointment":"aaaa1111","start":"2025-11-26 14:30","stylist":"Dr. Anjali Menon"}',
        '{"reply":"മറ്റന്നാൾ (Nov 26) ഉച്ചയ്ക്ക് 2:30 pm-ലേക്ക് അപ്പോയിന്റ്മെന്റ് മാറ്റിയിട്ടുണ്ട്.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: "എന്റെ അപ്പോയിന്റ്മെന്റ് മറ്റന്നാൾ ഉച്ചയ്ക്ക് 2:30-ലേക്ക് മാറ്റാമോ?" },
        {
          role: "assistant",
          content: "*മുമ്പ്:* നവംബർ 25, ചൊവ്വാഴ്ച, 10:00 am\n*സേവനം:* Consultation\n*ഡോക്ടർ:* Dr. Anjali Menon\n*തീയതി:* നവംബർ 26, ബുധനാഴ്ച\n*സമയം:* 2:30 pm\n\nമാറ്റട്ടെ?",
        },
        { role: "user", content: "അതെ, മാറ്റൂ" },
      ],
      run,
    });
    expect(out.decision.handoff).toBe(false);
    expect(out.steps.map((s) => s.call.tool)).toEqual(["my_appointments", "find_times", "reschedule"]);
    expect(ownList[0].starts_at).toBe("2025-11-26T09:00:00.000Z"); // 14:30 IST
  });

  it("cancels the right appointment when customer has multiple bookings (Malayalam & English)", async () => {
    const appts: OwnAppointment[] = [
      {
        id: "11111111-0000-0000-0000-000000000001",
        service: "Consultation",
        doctor_id: "d1",
        branch_id: "b1",
        starts_at: "2025-11-25T04:30:00Z",
        ends_at: "2025-11-25T05:00:00Z",
        status: "scheduled",
      },
      {
        id: "22222222-0000-0000-0000-000000000002",
        service: "Dental Cleaning",
        doctor_id: "d2",
        branch_id: "b2",
        starts_at: "2025-11-27T05:30:00Z",
        ends_at: "2025-11-27T06:30:00Z",
        status: "scheduled",
      },
    ];
    const { deps, ownList } = createClinicFixture(appts);
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const out = await converse({
      ask: scriptedModel([
        '{"action":"my_appointments"}',
        '{"action":"cancel","appointment":"22222222"}',
        '{"reply":"Thu 27 Nov-ലെ Dental Cleaning അപ്പോയിന്റ്മെന്റ് റദ്ദാക്കിയിട്ടുണ്ട്.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: "എന്റെ Dental Cleaning appointment cancel ചെയ്യണം" },
        summary("Thursday, 27 November", "11:00 am"),
        { role: "user", content: "അതെ" },
      ],
      run,
    });
    expect(out.decision.handoff).toBe(false);
    expect(ownList[0].status).toBe("scheduled");
    expect(ownList[1].status).toBe("cancelled");
  });

  it("handles appointment reminder requests and reminder confirmations in English and Malayalam", async () => {
    const appt: OwnAppointment = {
      id: "33333333-0000-0000-0000-000000000003",
      service: "Consultation",
      doctor_id: "d1",
      branch_id: "b1",
      starts_at: "2025-11-25T04:30:00Z",
      ends_at: "2025-11-25T05:00:00Z",
      status: "scheduled",
    };
    const { deps, ownList } = createClinicFixture([appt]);
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    // 1. Customer asks for a reminder in Malayalam
    const rem = await converse({
      ask: scriptedModel([
        '{"action":"my_appointments"}',
        '{"reply":"നിങ്ങൾക്ക് നാളെ (Tue 25 Nov) രാവിലെ 10:00 am-ന് Dr. Anjali Menon-ന്റെ കൂടെ Consultation ഉണ്ട്. ഇത് ഉറപ്പിക്കട്ടെ?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "എന്റെ അപ്പോയിന്റ്മെന്റ് എപ്പോഴാണ്? ഒന്ന് ഓർമ്മിപ്പിക്കാമോ?" }],
      run,
    });
    expect(rem.decision.handoff).toBe(false);
    expect(rem.steps[0].call.tool).toBe("my_appointments");

    // 2. Customer replies to confirm in Malayalam
    const conf = await converse({
      ask: scriptedModel([
        '{"action":"confirm","appointment":"33333333"}',
        '{"reply":"നന്ദി! നാളെ 10:00 am-നുള്ള നിങ്ങളുടെ Consultation ഉറപ്പിച്ചിട്ടുണ്ട്.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: "എന്റെ അപ്പോയിന്റ്മെന്റ് എപ്പോഴാണ്? ഒന്ന് ഓർമ്മിപ്പിക്കാമോ?" },
        { role: "assistant", content: rem.decision.reply },
        { role: "user", content: "അതെ, ഞാൻ വരും" },
      ],
      run,
    });
    expect(conf.decision.handoff).toBe(false);
    expect(conf.steps[0].call.tool).toBe("confirm");
    expect(ownList[0].status).toBe("confirmed");
  });

  it("includes Malayalam/Manglish & reminder/confirm instructions in the system prompt", () => {
    const prompt = buildSystemPrompt({
      clinicName: "Dr. 32 Dental",
      clinic: { slotMinutes: 30, code: "",
        hours: {
          "0": { open: false, start: "09:00", end: "18:00" },
          "1": { open: true, start: "09:00", end: "18:00" },
          "2": { open: true, start: "09:00", end: "18:00" },
          "3": { open: true, start: "09:00", end: "18:00" },
          "4": { open: true, start: "09:00", end: "18:00" },
          "5": { open: true, start: "09:00", end: "18:00" },
          "6": { open: true, start: "09:00", end: "18:00" },
        },
        holidays: [],
        closures: [],
      },
      services: [{ name: "Consultation", minutes: 30 }],
      doctors: [{ name: "Dr. Anjali Menon", branch: "Kochi" }],
      today: "Monday, 24 November 2025",
      booking: { todayIso: "2025-11-24", timezone: "Asia/Kolkata", daysAhead: 14, customerName: null },
    });
    expect(prompt).toContain('"action": "confirm"');
    expect(prompt).toContain("reminder");
    expect(prompt).toContain("any order");
    expect(prompt).toContain("നാളെ");
  });
});

describe("AI chat assistant — all-info vs few-info booking messages", () => {
  it("handles a full-info message ('Dr. Rohan Mathew on 21 Dec at 12:50 pm for Vigil Thomas') when 12:50 pm is free", async () => {
    const { deps, ownList } = createClinicFixture();
    // Use 10-min slot interval & Dec 2026 window so 12:50 pm exists on 2026-12-21 (Monday)
    deps.now = new Date("2026-12-08T04:00:00Z");
    deps.config = parseBookingConfig({
      ...deps.config,
      slotMinutes: 10,
      daysAhead: 21,
    });
    deps.services = [{ id: "s1", name: "Consultation", duration_min: 10, buffer_min: 0 }];
    deps.doctors = [
      { id: "d1", name: "Dr. Anjali Menon (Demo)", branch_id: "b1" },
      { id: "d2", name: "Dr. Rohan Mathew (Demo)", branch_id: "b2" },
    ];
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const msg =
      "Hi, I’d like to book a consultation with Dr. Rohan Mathew on Wednesday, 21 December at 12:50 pm. The appointment would be for Vigil Thomas. Please confirm if that time is available.";

    // Turn 1: checks availability with partial doctor name ("Dr. Rohan Mathew" -> "Dr. Rohan Mathew (Demo)")
    const t1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Rohan Mathew","date":"2026-12-21","time":"12:50"}',
        '{"reply":"Yes, 12:50 pm on Mon 21 Dec with Dr. Rohan Mathew (Demo) is available for Consultation. Shall I book it for Vigil Thomas?","handoff":false}',
      ]),
      turns: [{ role: "user", content: msg }],
      run,
    });
    expect(t1.decision.handoff).toBe(false);
    expect(t1.steps[0].result).toMatchObject({ ok: true, stylist: "Dr. Rohan Mathew (Demo)", askedTime: { time: "12:50", free: true } });
    const times = (t1.steps[0].result as unknown as { days: { times: string[] }[] }).days[0].times;
    expect(times).toContain("12:50");
    expect(ownList).toHaveLength(0); // not booked until confirmed

    // Turn 2: customer confirms -> books for Vigil Thomas
    const t2 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Consultation","stylist":"Dr. Rohan Mathew (Demo)","start":"2026-12-21 12:50","name":"Vigil Thomas"}',
        '{"reply":"Your Consultation with Dr. Rohan Mathew (Demo) on Mon 21 Dec at 12:50 pm is booked for Vigil Thomas.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: msg },
        { role: "assistant", content: t1.decision.reply },
        summary("Monday, 21 December", "12:50 pm"),
        { role: "user", content: "Yes, please book it." },
      ],
      run,
    });
    expect(t2.decision.handoff).toBe(false);
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Consultation", doctor_id: "d2", status: "scheduled" });
  });

  it("handles a full-info message when 12:50 pm is NOT available and offers nearest slots", async () => {
    // 30-min grid (12:00, 12:30, 13:00...) so 12:50 is not on the grid
    const { deps, ownList } = createClinicFixture();
    deps.now = new Date("2026-12-08T04:00:00Z");
    deps.config = parseBookingConfig({ ...deps.config, daysAhead: 21 });
    deps.doctors = [{ id: "d2", name: "Dr. Rohan Mathew (Demo)", branch_id: "b2" }];
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const t1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Rohan Mathew","date":"2026-12-21","after":"12:00"}',
        '{"reply":"12:50 pm is not available on 21 Dec with Dr. Rohan Mathew (Demo). Nearest free times are 12:30 pm, 1:00 pm, or 1:30 pm. Would you like one of these?","handoff":false}',
      ]),
      turns: [
        {
          role: "user",
          content:
            "Hi, I’d like to book a consultation with Dr. Rohan Mathew on 21 December at 12:50 pm for Vigil Thomas. Is it available?",
        },
      ],
      run,
    });
    expect(t1.decision.handoff).toBe(false);
    const times = (t1.steps[0].result as unknown as { days: { times: string[] }[] }).days[0].times;
    expect(times).not.toContain("12:50");
    expect(times).toContain("12:30");
    expect(ownList).toHaveLength(0);
  });

  it("handles few-info messages (only service+date, only doctor+time, or minimal 'book')", async () => {
    const { deps, ownList } = createClinicFixture();
    deps.now = new Date("2026-12-08T04:00:00Z");
    deps.config = parseBookingConfig({ ...deps.config, daysAhead: 21 });
    deps.doctors = [
      { id: "d1", name: "Dr. Anjali Menon", branch_id: "b1" },
      { id: "d2", name: "Dr. Rohan Mathew", branch_id: "b2" },
    ];
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    // 1. Only service + date ("Consultation on 21 Dec") -> checks any doctor, offers times
    const few1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"any","date":"2026-12-21","after":""}',
        '{"reply":"On 21 Dec we have 9:00 am, 9:30 am, and 10:00 am with Dr. Anjali Menon or Dr. Rohan Mathew. Which time and doctor would you prefer, and what is your name?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "Consultation on 21 December" }],
      run,
    });
    expect(few1.decision.handoff).toBe(false);
    expect(few1.steps[0].result).toMatchObject({ ok: true, stylist: "any" });

    // 2. Only doctor + time (missing service) -> asks which service first
    const few2 = await converse({
      ask: scriptedModel([
        '{"reply":"Sure! Which service would you like to book with Dr. Rohan Mathew on 21 December?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "Dr. Rohan Mathew on 21 Dec afternoon" }],
      run,
    });
    expect(few2.decision.handoff).toBe(false);
    expect(few2.steps).toHaveLength(0);

    // 3. Minimal ("I want to book") -> asks for service and preferred day/time
    const few3 = await converse({
      ask: scriptedModel([
        '{"reply":"I can help you book! Which service would you like, and what day or time works best?","handoff":false}',
      ]),
      turns: [{ role: "user", content: "I want to book" }],
      run,
    });
    expect(few3.decision.handoff).toBe(false);
    expect(ownList).toHaveLength(0);

    // 4. Doctor + Name only ("Hi, I’d like to book an appointment with Dr. Rohan Mathew. My name is Vigil Thomas.")
    // -> asks for service & preferred day/time, then checks Dr. Rohan Mathew's next open days and books for Vigil Thomas
    const docAndNameMsg = "Hi, I’d like to book an appointment with Dr. Rohan Mathew. My name is Vigil Thomas.";
    const dn1 = await converse({
      ask: scriptedModel([
        '{"reply":"Hi Vigil Thomas! Which service would you like to book with Dr. Rohan Mathew, and which day or time works best?","handoff":false}',
      ]),
      turns: [{ role: "user", content: docAndNameMsg }],
      run,
    });
    expect(dn1.decision.handoff).toBe(false);
    expect(dn1.steps).toHaveLength(0);

    const dn2 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Rohan Mathew","date":"","after":""}',
        '{"reply":"Dr. Rohan Mathew is free on Tue 8 Dec at 9:00 am, 9:30 am, or 10:00 am for Consultation. Which time would you like?","handoff":false}',
      ]),
      turns: [
        { role: "user", content: docAndNameMsg },
        { role: "assistant", content: dn1.decision.reply },
        { role: "user", content: "Consultation, anytime soon" },
      ],
      run,
    });
    expect(dn2.decision.handoff).toBe(false);
    expect(dn2.steps[0].result).toMatchObject({ ok: true, stylist: "Dr. Rohan Mathew" });

    const dn3 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Consultation","stylist":"Dr. Rohan Mathew","start":"2026-12-09 10:00","name":"Vigil Thomas"}',
        '{"reply":"Booked Consultation with Dr. Rohan Mathew on Wed 9 Dec at 10:00 am for Vigil Thomas.","handoff":false}',
      ]),
      turns: [{ role: "user", content: "Tomorrow at 10:00 am please" }, summary("Wednesday, 9 December", "10:00 am"), { role: "user", content: "yes" }],
      run,
    });
    expect(dn3.decision.handoff).toBe(false);
    expect(dn3.steps[0].result).toMatchObject({ ok: true });
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Consultation", doctor_id: "d2", status: "scheduled" });
  });

  it("handles short time reply ('12:30PM') -> shows confirmation summary -> books on 'no change'", async () => {
    const { deps, ownList } = createClinicFixture();
    deps.now = new Date("2026-12-08T04:00:00Z");
    deps.config = parseBookingConfig({ ...deps.config, daysAhead: 21 });
    deps.doctors = [{ id: "d2", name: "Dr. Rohan Mathew", branch_id: "b2" }];
    const run = (call: Parameters<typeof runTool>[1]) => runTool(deps, call);

    const firstMsg =
      "Hi, I’d like to book a consultation with Dr. Rohan Mathew on Wednesday, 21 December at 12:50 pm. The appointment would be for Vigil Thomas. Please confirm if that time is available.";

    // Turn 1: offers 12:30 pm on Tue 15 Dec
    const t1 = await converse({
      ask: scriptedModel([
        '{"action":"find_times","service":"Consultation","stylist":"Dr. Rohan Mathew","date":"2026-12-15","after":"11:30"}',
        '{"reply":"12:50 pm on 21 Dec isn\'t open. Available on Tue 15 Dec: 12:30 pm, 1:00 pm, 1:30 pm, 11:30 am, 12:00 pm. Let me know which works.","handoff":false}',
      ]),
      turns: [{ role: "user", content: firstMsg }],
      run,
    });
    expect(t1.decision.handoff).toBe(false);

    // Turn 2: customer sends short "12:30PM" -> AI shows confirmation summary (no handoff!)
    const t2 = await converse({
      ask: scriptedModel([
        '{"reply":"Please confirm your appointment details:\\n• Service: Consultation\\n• Doctor: Dr. Rohan Mathew\\n• Date & Time: Tue 15 Dec, 12:30 pm\\n• Name: Vigil Thomas\\n\\nReply Yes to confirm or let me know if you\'d like any changes.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: firstMsg },
        { role: "assistant", content: t1.decision.reply },
        { role: "user", content: "12:30PM" },
      ],
      run,
    });
    expect(t2.decision.handoff).toBe(false);
    expect(t2.decision.reply).toContain("12:30 pm");
    expect(ownList).toHaveLength(0);

    // Turn 3: customer says "No change, confirm" -> books it
    const t3 = await converse({
      ask: scriptedModel([
        '{"action":"book","service":"Consultation","stylist":"Dr. Rohan Mathew","start":"2026-12-15 12:30","name":"Vigil Thomas"}',
        '{"reply":"Your Consultation with Dr. Rohan Mathew on Tue 15 Dec at 12:30 pm is booked for Vigil Thomas.","handoff":false}',
      ]),
      turns: [
        { role: "user", content: firstMsg },
        { role: "assistant", content: t1.decision.reply },
        { role: "user", content: "12:30PM" },
        { role: "assistant", content: t2.decision.reply },
        { role: "user", content: "No change, confirm" },
      ],
      run,
    });
    expect(t3.decision.handoff).toBe(false);
    expect(t3.steps[0].result).toMatchObject({ ok: true });
    expect(ownList).toHaveLength(1);
    expect(ownList[0]).toMatchObject({ service: "Consultation", doctor_id: "d2", status: "scheduled" });
  });
});
