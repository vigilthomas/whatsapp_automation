import { describe, expect, it, vi } from "vitest";
import { DEFAULT_CLINIC_SETTINGS, parseClinicSettings } from "@/lib/clinic/settings";
import { converse } from "./conversation";
import { DEFAULT_HANDOFF_REPLY, RESET_REPLY, buildSystemPrompt, effectiveMode, isResetCommand, parseModelReply, readHistory, toTurns } from "./model";

describe("effectiveMode", () => {
  it("uses the chat's own switch, else the account default", () => {
    expect(effectiveMode("human", true)).toBe("human");
    expect(effectiveMode("bot", false)).toBe("bot");
    expect(effectiveMode(null, true)).toBe("bot");
    expect(effectiveMode(undefined, false)).toBe("human");
  });
});

describe("parseModelReply", () => {
  it("takes a clean answer", () => {
    expect(parseModelReply('{"reply":"We open at 9.","handoff":false}')).toEqual({ reply: "We open at 9.", handoff: false, reason: "" });
  });

  it("finds the JSON inside fences or prose", () => {
    const out = parseModelReply('Sure!\n```json\n{"reply":"Hi","handoff":false}\n```');
    expect(out).toEqual({ reply: "Hi", handoff: false, reason: "" });
  });

  it("passes a handoff through with the reason for staff, always with the one fixed message", () => {
    expect(parseModelReply('{"reply":"A colleague will reply.","handoff":true,"reason":"Asks about insurance"}')).toEqual({
      reply: DEFAULT_HANDOFF_REPLY,
      handoff: true,
      reason: "Asks about insurance",
    });
    expect(DEFAULT_HANDOFF_REPLY).toBe("Thanks for your message. A member of our team will reply to you shortly.");
  });

  it("reads the appointment id for confirm, cancel and reschedule", () => {
    expect(parseModelReply('{"action":"confirm","appointment":"6f1c-a"}').tool).toMatchObject({ tool: "confirm", appointment: "6f1c-a" });
    expect(parseModelReply('{"action":"cancel","appointment":"6f1c-a"}').tool).toMatchObject({ tool: "cancel", appointment: "6f1c-a" });
    expect(parseModelReply('{"action":"reschedule","appointment_id":"6f1c-a","start":"2025-11-25 10:00"}').tool).toMatchObject({
      tool: "reschedule",
      appointment: "6f1c-a",
      start: "2025-11-25 10:00",
    });
    expect(parseModelReply('{"action":"my_appointments"}').tool).toMatchObject({ tool: "my_appointments" });
  });

  it("accepts doctor/service_name/id aliases and split date+time", () => {
    expect(
      parseModelReply('{"action":"book","service_name":"Consultation","doctor":"Dr. Anjali","date":"2025-11-25","time":"10:00","name":"Meera"}').tool,
    ).toMatchObject({
      tool: "book",
      service: "Consultation",
      stylist: "Dr. Anjali",
      start: "2025-11-25 10:00",
      name: "Meera",
    });
    expect(parseModelReply('{"action":"confirm","id":"6f1c-a"}').tool).toMatchObject({ tool: "confirm", appointment: "6f1c-a" });
  });

  it("preserves Malayalam and Manglish replies", () => {
    const ml = parseModelReply('{"reply":"നാളെ രാവിലെ 10:00 am-ന് ബുക്ക് ചെയ്യട്ടെ?","handoff":false}');
    expect(ml).toEqual({ reply: "നാളെ രാവിലെ 10:00 am-ന് ബുക്ക് ചെയ്യട്ടെ?", handoff: false, reason: "" });
  });

  it("reads a reply written with real line breaks inside the JSON", () => {
    // Gemini, in Malayalam, right after a booking.
    const raw = '{"reply": "ബുക്ക് ചെയ്തു.\n\nമറ്റെന്തെങ്കിലും \\"സഹായം\\" വേണോ?",\n "handoff": false, "reason": "", "buttons": "menu"}';
    expect(parseModelReply(raw)).toEqual({ reply: 'ബുക്ക് ചെയ്തു.\n\nമറ്റെന്തെങ്കിലും "സഹായം" വേണോ?', handoff: false, reason: "", buttons: "menu" });
  });

  it("marks an unreadable answer so the caller can ask once more", () => {
    expect(parseModelReply("Sure, 10am works").unreadable).toBe(true);
    expect(parseModelReply('{"reply":"Hi","handoff":false}').unreadable).toBeUndefined();
  });

  it("reads a booking tool call and trims its arguments", () => {
    const out = parseModelReply('{"tool":"book","service":" Hair Spa ","stylist":"any","start":"2025-11-25 10:00","name":"Meera"}');
    expect(out.tool).toEqual({ tool: "book", service: "Hair Spa", stylist: "any", date: "", start: "2025-11-25 10:00", name: "Meera", appointment: "", after: "" });
    expect(out.handoff).toBe(false);
    // An unknown tool is not a tool call; with no reply it is a handoff.
    expect(parseModelReply('{"tool":"cancel_all"}')).toMatchObject({ handoff: true });
    // "action" is the wording the prompt uses now.
    expect(parseModelReply('{"action":"find_times","service":"Hair Spa","stylist":"any","date":""}').tool).toMatchObject({
      tool: "find_times",
      service: "Hair Spa",
    });
  });

  it("hands over when the answer is unreadable or empty — never guesses", () => {
    expect(parseModelReply("I think we open at 8?")).toMatchObject({ handoff: true, reply: DEFAULT_HANDOFF_REPLY });
    expect(parseModelReply('{"reply":"","handoff":false}').handoff).toBe(true);
    expect(parseModelReply(null).handoff).toBe(true);
  });
});

describe("buildSystemPrompt", () => {
  it("lists hours, closures, services, doctors and the clinic's instructions", () => {
    const prompt = buildSystemPrompt({
      clinicName: "Smile Dental",
      clinic: parseClinicSettings({ holidays: [{ date: "2026-12-25", name: "Christmas", yearly: true }] }),
      services: [{ name: "Cleaning", minutes: 30 }],
      doctors: [{ name: "Dr Rao", branch: "Kochi" }],
      instructions: "Consultation fee is 500 rupees.",
      today: "Friday, 20 November 2026",
    });
    expect(prompt).toContain("Smile Dental");
    expect(prompt).toContain("Sunday: closed");
    expect(prompt).toContain("Monday: 09:00–18:00");
    expect(prompt).toContain("12-25 every year: Christmas");
    expect(prompt).toContain("Cleaning (about 30 min)");
    expect(prompt).toContain("Dr Rao (Kochi)");
    expect(prompt).toContain("Consultation fee is 500 rupees.");
  });

  it("adds the booking tools only when booking is on", () => {
    const base = { clinicName: "X", clinic: DEFAULT_CLINIC_SETTINGS, services: [], doctors: [], today: "today" };
    expect(buildSystemPrompt(base)).toContain('send the word "book"');
    const withBooking = buildSystemPrompt({
      ...base,
      booking: { todayIso: "2025-11-24", timezone: "Asia/Kolkata", daysAhead: 14, customerName: "Meera" },
    });
    expect(withBooking).toContain('"action": "find_times"');
    expect(withBooking).toContain('"action": "book"');
    expect(withBooking).toContain("Today is 2025-11-24");
    expect(withBooking).toContain("Saved name: Meera");
    expect(withBooking).not.toContain('send the word "book"');
    // Own appointments: look up, cancel, move — never anyone else's.
    expect(withBooking).toContain('"action": "my_appointments"');
    expect(withBooking).toContain('"action": "cancel"');
    expect(withBooking).toContain('"action": "reschedule"');
    expect(withBooking).toContain("only this WhatsApp number");
    expect(withBooking).toContain("no_show");
    expect(withBooking).not.toContain("To cancel or move an existing booking, hand the chat to staff");
  });

  it("writes the calendar and the customer's live upcoming appointments", () => {
    const prompt = buildSystemPrompt({
      clinicName: "X",
      clinic: DEFAULT_CLINIC_SETTINGS,
      services: [{ name: "Consultation", minutes: 20 }],
      doctors: [],
      today: "today",
      booking: {
        todayIso: "2026-12-14",
        timezone: "Asia/Kolkata",
        daysAhead: 14,
        customerName: null,
        calendar: [
          { date: "2026-12-14", weekday: "Monday", open: false },
          { date: "2026-12-15", weekday: "Tuesday", open: true },
        ],
        upcoming: ["[id 3f2c2001] Consultation — Dr. Rohan Mathew — Tuesday, 15 December at 12:30 pm — scheduled"],
      },
    });
    // Dates and weekdays only — open/closed comes from find_times, never from this list.
    expect(prompt).toContain("2026-12-14 Monday (today)\n");
    expect(prompt).toContain("2026-12-15 Tuesday\n");
    expect(prompt).not.toContain("— closed");
    expect(prompt).toContain("check again every time");
    // After booking: the template card carries the details; the reply only offers next steps.
    expect(prompt).toContain("do NOT repeat");
    expect(prompt).toContain("Anything else I can help with?");
    // The choices are buttons (buttons.ts), never listed in the text.
    expect(prompt).toContain('add "buttons" to the reply JSON');
    expect(prompt).not.toContain("• Reschedule an appointment");
    expect(prompt).toContain("[id 3f2c2001] Consultation — Dr. Rohan Mathew — Tuesday, 15 December at 12:30 pm — scheduled");
    // The app asks for what is missing, one step at a time (flow.ts).
    expect(prompt).toContain("Never ask for a missing detail yourself");
    // Never a canned holding message; a handover sends nothing.
    expect(prompt).not.toContain("member of our team");
  });

  it("names the languages, scripts, and reminder/confirm actions", () => {
    const prompt = buildSystemPrompt({
      clinicName: "X",
      clinic: DEFAULT_CLINIC_SETTINGS,
      services: [],
      doctors: [],
      today: "today",
      booking: { todayIso: "2025-11-24", timezone: "Asia/Kolkata", daysAhead: 14, customerName: null },
    });
    expect(prompt).toContain("Malayalam");
    expect(prompt).toContain("ഓർമ്മിപ്പിക്കണം");
    expect(prompt).toContain('"action": "confirm"');
    expect(prompt).toContain("Hindi");
  });

  it("says when nothing is listed instead of leaving blanks", () => {
    const prompt = buildSystemPrompt({ clinicName: "X", clinic: DEFAULT_CLINIC_SETTINGS, services: [], doctors: [], today: "today" });
    expect(prompt).toContain("Services:\n- not listed");
  });
});

describe("readHistory", () => {
  const summary =
    "Please check your appointment:\n\n*Service:* Dental cleaning\n*Doctor:* Dr. Arjun Pillai\n*Date:* Friday, 18 December\n*Time:* 10:00 am\n\nShall I book it?";
  // Newest first, as the runner's query returns them.
  const rows = [
    { sender_type: "customer", content_text: "Yes, book it" },
    { sender_type: "bot", content_text: summary },
    { sender_type: "customer", content_text: "arjun" },
    { sender_type: "bot", content_text: "Which doctor would you prefer?" },
    { sender_type: "customer", content_text: "fri 18 dec, 10" },
  ];

  it("takes the newest message we sent as the one being answered, and keeps the rows as they were", () => {
    const before = structuredClone(rows);
    const { turns, lastShown } = readHistory(rows);
    expect(lastShown).toBe(summary);
    expect(turns[0].content).toBe("fri 18 dec, 10");
    expect(turns.at(-1)).toEqual({ role: "user", content: "Yes, book it" });
    expect(rows).toEqual(before);
    expect(readHistory([]).lastShown).toBe("");
  });

  it("books on the first yes to the summary", async () => {
    const { turns, lastShown } = readHistory(rows);
    const answers = [
      '{"action":"book","service":"Dental cleaning","stylist":"Dr. Arjun Pillai","start":"2026-12-18 10:00"}',
      '{"reply":"Booked!","handoff":false}',
    ];
    const run = vi.fn(async () => ({ ok: true as const }));
    const { decision } = await converse({ ask: async () => answers.shift()!, turns, lastShown, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(decision.reply).toBe("Booked!");
  });
});

describe("toTurns", () => {
  it("maps senders, merges runs and starts on the patient", () => {
    const turns = toTurns([
      { sender_type: "agent", content_text: "Welcome!" },
      { sender_type: "customer", content_text: "Hi" },
      { sender_type: "customer", content_text: "Open today?" },
      { sender_type: "bot", content_text: "Yes, 9 to 6." },
      { sender_type: "customer", content_text: "" },
    ]);
    expect(turns).toEqual([
      { role: "user", content: "Hi\nOpen today?" },
      { role: "assistant", content: "Yes, 9 to 6." },
    ]);
  });
});

describe("isResetCommand", () => {
  it("recognises the customer's own start-over commands", () => {
    for (const t of ["/clear", "/new", "/restart", " /CLEAR ", "/reset"]) expect(isResetCommand(t)).toBe(true);
  });
  it("leaves ordinary messages alone", () => {
    for (const t of ["clear", "new appointment", "please /clear my booking", "", "/clearance"]) expect(isResetCommand(t)).toBe(false);
  });
  it("has a short fixed reply", () => {
    expect(RESET_REPLY.length).toBeGreaterThan(5);
  });
});
