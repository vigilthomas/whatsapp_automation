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
import { confirmedStart, isCancelRequest, isSummary } from "./buttons";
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
  lastShown,
}: {
  ask: (turns: ChatTurn[]) => Promise<string>;
  /** The history; actions and their results are appended to it. */
  turns: ChatTurn[];
  run: (call: ToolCall) => Promise<ToolResult>;
  /**
   * The one message the customer is answering. A turn joins consecutive
   * messages, and the confirmation card ("Time: … Service: … Token: …")
   * followed by "anything else?" would read as a summary awaiting a yes.
   * Default: the whole previous turn.
   */
  lastShown?: string;
}): Promise<{ decision: ModelDecision; steps: ConverseStep[] }> {
  const steps: ConverseStep[] = [];
  let retried = false;
  // The customer's newest message (consecutive messages are joined by newlines).
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.content.split("\n").pop() ?? "";
  const declined = isDeclineOnly(lastUser);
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
    const call = decision.tool;
    const result: ToolResult =
      declined && GUARDED.has(call.tool)
        ? {
            ok: false,
            error: `Not done: their last message only says "${lastUser.trim()}" — that is not a request to book, check, confirm, cancel or move anything. Take no action; just answer it (after something was done: a warm goodbye; after a summary: ask what they would like to change).`,
          }
        : NEEDS_SUMMARY.has(call.tool) && !confirmedStart(shown, call.start)
          ? {
              ok: false,
              error: `Nothing saved yet: they haven't confirmed a summary with this date and time. Reply now with the summary (each detail on its own labelled line, with the date and the time like 12:30 pm), ask "shall I ${call.tool === "book" ? "book" : "move"} it?", and run ${call.tool} only after they agree. If you don't know the time is free, run find_times first.`,
            }
          : call.tool === "cancel" && (!isSummary(shown) || isCancelRequest(lastUser))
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
  return { decision, steps };
}

/** The call's arguments without empty ones, as the model wrote them. */
function withoutTool(call: ToolCall): Record<string, string> {
  const { tool: _tool, ...args } = call;
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v));
}
