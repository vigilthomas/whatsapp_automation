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
// once more before handing over. Anything else that goes wrong ends in
// a handoff, whose message is always DEFAULT_HANDOFF_REPLY.
// ============================================================

import type { ToolCall, ToolResult } from "./booking";
import { DEFAULT_HANDOFF_REPLY, parseModelReply, type ChatTurn, type ModelDecision } from "./model";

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

/** Actions allowed while answering one inbound message. */
export const MAX_TOOL_ROUNDS = 4;

export interface ConverseStep {
  call: ToolCall;
  result: ToolResult;
}

export async function converse({
  ask,
  turns,
  run,
}: {
  ask: (turns: ChatTurn[]) => Promise<string>;
  /** The history; actions and their results are appended to it. */
  turns: ChatTurn[];
  run: (call: ToolCall) => Promise<ToolResult>;
}): Promise<{ decision: ModelDecision; steps: ConverseStep[] }> {
  const steps: ConverseStep[] = [];
  let retried = false;
  // The customer's newest message (consecutive messages are joined by newlines).
  const lastUser = [...turns].reverse().find((t) => t.role === "user")?.content.split("\n").pop() ?? "";
  const declined = isDeclineOnly(lastUser);
  const next = async (): Promise<ModelDecision> => {
    const d = parseModelReply(await ask(turns));
    if (!d.unreadable || retried) return d;
    retried = true;
    return parseModelReply(
      await ask([
        ...turns,
        { role: "user", content: "(from the system) Your last answer was not valid JSON. Answer again with ONLY the JSON object." },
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
