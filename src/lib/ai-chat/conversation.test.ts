import { describe, expect, it, vi } from "vitest";

import { DEFAULT_HANDOFF_REPLY, type ChatTurn } from "./model";
import { MAX_TOOL_ROUNDS, converse, isDeclineOnly } from "./conversation";

const user = (content: string): ChatTurn => ({ role: "user", content });

/** A fake model that answers with the given strings in order. */
function model(...answers: string[]) {
  const seen: ChatTurn[][] = [];
  const ask = vi.fn(async (turns: ChatTurn[]) => {
    seen.push(turns.map((t) => ({ ...t })));
    return answers.shift() ?? "";
  });
  return { ask, seen };
}

describe("converse", () => {
  it("returns a plain answer without running anything", async () => {
    const { ask } = model('{"reply":"We open at 9.","handoff":false}');
    const run = vi.fn();
    const out = await converse({ ask, turns: [user("When do you open?")], run });
    expect(out.decision).toMatchObject({ reply: "We open at 9.", handoff: false });
    expect(run).not.toHaveBeenCalled();
  });

  it("runs each action, feeds the result back and answers", async () => {
    const { ask, seen } = model(
      '{"action":"my_appointments"}',
      '{"reply":"You have Hair Spa on Tue 25 Nov at 10:00 am.","handoff":false}',
    );
    const run = vi.fn(async () => ({ ok: true as const, upcoming: [] }));
    const out = await converse({ ask, turns: [user("When is my appointment?")], run });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ tool: "my_appointments" }));
    expect(seen[1].at(-1)?.content).toContain("ACTION RESULT for my_appointments");
    expect(out.decision.reply).toContain("Hair Spa");
    expect(out.steps).toHaveLength(1);
  });

  it("asks once more when the answer is unreadable, then hands over with the fixed message", async () => {
    const once = model("Sure! 10am works.", '{"reply":"Booked?","handoff":false}');
    expect((await converse({ ask: once.ask, turns: [user("10am")], run: vi.fn() })).decision).toMatchObject({ handoff: false });

    const prose = model("Sure!", "We have 10 am. Which time works?");
    expect((await converse({ ask: prose.ask, turns: [user("10am")], run: vi.fn() })).decision).toEqual({ reply: "We have 10 am. Which time works?", handoff: false, reason: "" });

    const twice = model("Sure!", '{"reply": "cut off');
    const out = await converse({ ask: twice.ask, turns: [user("10am")], run: vi.fn() });
    expect(out.decision).toMatchObject({ handoff: true, reply: DEFAULT_HANDOFF_REPLY });
    expect(twice.ask).toHaveBeenCalledTimes(2);
  });

  it(`stops after ${MAX_TOOL_ROUNDS} actions and hands over`, async () => {
    const { ask } = model(...Array.from({ length: 10 }, () => '{"action":"find_times","service":"X"}'));
    const run = vi.fn(async () => ({ ok: true as const }));
    const out = await converse({ ask, turns: [user("book")], run });
    expect(run).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(out.decision).toMatchObject({ handoff: true, reply: DEFAULT_HANDOFF_REPLY });
  });

  it("allows look-up, find times and reschedule in one message", () => {
    expect(MAX_TOOL_ROUNDS).toBeGreaterThanOrEqual(4);
  });
});

describe("a message that only says no", () => {
  it("recognises no in English, Malayalam and Manglish — not yes or a time", () => {
    for (const t of ["no", "No.", "no thanks", "Nope 👍", "nothing", "വേണ്ട", "ഇല്ല", "മതി", "ഇല്ല നന്ദി", "illa", "venda"]) expect(isDeclineOnly(t)).toBe(true);
    for (const t of ["yes", "ok", "അതെ", "12:30", "no, make it 4 pm", "I can't come", "cancel"]) expect(isDeclineOnly(t)).toBe(false);
  });

  it("never books or checks times for it — the model is told to just answer", async () => {
    const { ask, seen } = model(
      '{"action":"book","service":"Consultation","stylist":"Dr X","start":"2026-12-16 11:00","name":"A"}',
      '{"reply":"Have a great day!","handoff":false}',
    );
    const run = vi.fn();
    const out = await converse({
      ask,
      turns: [user("book 11 am"), { role: "assistant", content: "Booked. Anything else?" }, user("no")],
      run,
    });
    expect(run).not.toHaveBeenCalled();
    expect(out.steps[0].result).toMatchObject({ ok: false });
    expect(seen[1][seen[1].length - 1].content).toContain("Take no action");
    expect(out.decision.reply).toBe("Have a great day!");
  });
});

describe("ask before saving", () => {
  const book = '{"action":"book","service":"Consultation","stylist":"Dr X","start":"2026-12-16 11:00","name":"A"}';
  const summary = (date: string, time: string): ChatTurn => ({
    role: "assistant",
    content: `Please check:\n\n*Service:* Consultation\n*Doctor:* Dr X\n*Date:* ${date}\n*Time:* ${time}\n\nShall I book it?`,
  });
  const attempt = async (turns: ChatTurn[], action = book) => {
    const { ask, seen } = model(action, '{"reply":"ok","handoff":false}');
    const run = vi.fn(async () => ({ ok: true as const }));
    await converse({ ask, turns, run });
    return { run, seen };
  };

  it("doesn't book from the first message, however complete — it asks for the summary", async () => {
    const { run, seen } = await attempt([user("Book Dr X on 16 December at 11 am for A, no need to ask")]);
    expect(run).not.toHaveBeenCalled();
    expect(seen[1].at(-1)?.content).toContain("Nothing saved yet");
  });

  it("doesn't book from a list of times, or a summary of another time or day", async () => {
    const list: ChatTurn = { role: "assistant", content: "Here are the available slots:\n\n*Dr X – Aluva*\n• Wednesday, 16 December:\n    ◦ 11:00 am\n    ◦ 11:30 am\n• Thursday, 17 December:\n    ◦ 11:00 am\n\nWhich time works?" };
    for (const shown of [list, summary("Wednesday, 16 December", "11:30 am"), summary("Thursday, 17 December", "11:00 am")]) {
      expect((await attempt([user("book"), shown, user("11 am")])).run).not.toHaveBeenCalled();
    }
  });

  it("books and moves once that summary was shown", async () => {
    const turns = () => [user("book"), summary("Wednesday, 16 December", "11:00 am"), user("yes")];
    expect((await attempt(turns())).run).toHaveBeenCalledOnce();
    expect((await attempt(turns(), '{"action":"reschedule","appointment":"a1","start":"2026-12-16 11:00"}')).run).toHaveBeenCalledOnce();
  });

  it("doesn't take the confirmation card plus 'anything else?' for a summary", async () => {
    const card = "Your appointment is confirmed.\n\nTime: Wednesday, 16 December, 11:00 am\nService: Consultation\nToken: 1";
    const { ask } = model('{"action":"cancel","appointment":"a1"}', '{"reply":"ok","handoff":false}');
    const run = vi.fn();
    await converse({ ask, run, lastShown: "Anything else I can help with?", turns: [user("yes"), { role: "assistant", content: `${card}\nAnything else I can help with?` }, user("My appointments")] });
    expect(run).not.toHaveBeenCalled();
  });

  it("cancels only after a yes to that appointment's summary, not from the Cancel button itself", async () => {
    const cancel = '{"action":"cancel","appointment":"a1"}';
    const shown = summary("Wednesday, 16 December", "11:00 am");
    expect((await attempt([user("cancel my appointment")], cancel)).run).not.toHaveBeenCalled();
    expect((await attempt([user("my appointments"), shown, user("Cancel appointment")], cancel)).run).not.toHaveBeenCalled();
    expect((await attempt([user("cancel"), shown, user("Yes, cancel it")], cancel)).run).toHaveBeenCalledOnce();
  });

  it("ends on 'No, nothing else': nothing is run and nothing more is offered", async () => {
    for (const bye of ["No, nothing else", "ഇല്ല, ഒന്നും വേണ്ട", "नहीं, बस इतना ही"]) {
      const { ask } = model('{"action":"find_times","service":"Consultation"}', '{"reply":"See you soon!","handoff":false,"buttons":"menu"}');
      const run = vi.fn();
      const { decision } = await converse({ ask, run, turns: [user("hi"), { role: "assistant", content: "Anything else?" }, user(bye)] });
      expect(run).not.toHaveBeenCalled();
      expect(decision).toMatchObject({ reply: "See you soon!", handoff: false });
      expect(decision.buttons).toBeUndefined();
    }
  });
});

describe("a date with the wrong year", () => {
  const days = { first: "2026-12-17", last: "2027-01-15" };
  const asked = async (action: object, lastShown = "") => {
    const run = vi.fn(async () => ({ ok: true as const }));
    const { ask } = model(JSON.stringify(action), '{"reply":"Done.","handoff":false}');
    await converse({ ask, turns: [user("24 december evening")], run, days, lastShown });
    return run.mock.calls[0] as unknown[] | undefined;
  };

  it("means the coming one", async () => {
    expect(await asked({ action: "find_times", date: "2024-12-24" })).toEqual([expect.objectContaining({ date: "2026-12-24" })]);
    expect(await asked({ action: "find_times", date: "2026-01-05" })).toEqual([expect.objectContaining({ date: "2027-01-05" })]);
  });

  it("leaves a day that really has passed, or is too far ahead", async () => {
    expect(await asked({ action: "find_times", date: "2026-12-16" })).toEqual([expect.objectContaining({ date: "2026-12-16" })]);
    expect(await asked({ action: "find_times", date: "2027-12-24" })).toEqual([expect.objectContaining({ date: "2027-12-24" })]);
  });

  it("is put right when booking too", async () => {
    const card = "*Service:* Dental cleaning\n*Date:* Thursday, 24 December\n*Time:* 5:00 pm\n\nShall I book it?";
    expect(await asked({ action: "book", start: "2024-12-24 17:00" }, card)).toEqual([expect.objectContaining({ start: "2026-12-24 17:00" })]);
  });
});
