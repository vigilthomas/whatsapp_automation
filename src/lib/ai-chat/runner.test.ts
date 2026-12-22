import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, unknown>,
  inserts: [] as { table: string; row: unknown }[],
  updates: [] as { table: string; row: unknown }[],
  converse: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/automations/admin-client", () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const query: unknown = new Proxy(
        {},
        {
          get: (_target, method) => {
            if (method === "then") {
              return (resolve: (r: unknown) => void) => resolve(mocks.tables[table] ?? { data: null, error: null });
            }
            return (row: unknown) => {
              if (method === "insert") mocks.inserts.push({ table, row });
              if (method === "update") mocks.updates.push({ table, row });
              return query;
            };
          },
        },
      );
      return query;
    },
  }),
}));
vi.mock("./conversation", () => ({ converse: mocks.converse }));
vi.mock("@/lib/whatsapp/send-message", () => ({
  SendMessageError: class extends Error {},
  sendMessageToConversation: mocks.send,
}));

import { RATE_LIMITS, __resetRateLimitForTests } from "@/lib/rate-limit";
import { parseBookingConfig } from "@/lib/booking/settings";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { contactTools, dispatchInboundToAi } from "./runner";
import type { ToolCall } from "./booking";

const { limit } = RATE_LIMITS.aiAutoReplyAccount;
const message = (accountId = "acc", conversationId = "chat") =>
  dispatchInboundToAi({ accountId, conversationId, contactId: "con", text: "What are your hours?" });

beforeEach(() => {
  __resetRateLimitForTests();
  mocks.inserts = [];
  mocks.updates = [];
  mocks.converse.mockReset().mockResolvedValue({ decision: { handoff: false, reply: "9 to 5" }, steps: [], flow: null });
  mocks.send.mockReset().mockResolvedValue({ messageId: "m1" });
  mocks.tables = {
    ai_configs: {
      data: { provider: "groq", model: "m", api_key: "k", is_active: true, auto_reply_enabled: true, handoff_agent_id: "agent" },
      error: null,
    },
    conversations: { data: { ai_mode: "bot", assigned_agent_id: null }, error: null },
  };
});

describe("account-wide AI reply limit", () => {
  it("stops calling the model past the limit and flags the chat once", async () => {
    for (let i = 0; i < limit; i++) expect((await message()).replied).toBe(true);
    expect(mocks.converse).toHaveBeenCalledTimes(limit);

    expect(await message()).toEqual({ replied: false, handedOff: true });
    expect(await message()).toEqual({ replied: false, handedOff: false });
    expect(mocks.converse).toHaveBeenCalledTimes(limit);
    expect(mocks.send).toHaveBeenCalledTimes(limit);
    // One notification, however many messages keep coming.
    expect(mocks.inserts.filter((i) => i.table === "notifications")).toHaveLength(1);
    expect(mocks.updates).toContainEqual({
      table: "conversations",
      row: expect.objectContaining({ ai_handoff_summary: expect.stringContaining("Too many messages") }),
    });
  });

  it("counts every chat of one account together, and accounts apart", async () => {
    for (let i = 0; i < limit; i++) await message("acc", `chat-${i}`);
    expect((await message("acc", "another")).replied).toBe(false);
    expect((await message("other", "chat")).replied).toBe(true);
  });
});

describe("contactTools", () => {
  it("tells the model to hand over when booking data can't be loaded", async () => {
    mocks.tables.doctors = { data: null, error: { code: "57014", message: "timeout" } };
    const { run } = contactTools(supabaseAdmin(), {
      accountId: "acc",
      contactId: "con",
      bookingConfig: parseBookingConfig(null),
      customerName: null,
    });
    const call: ToolCall = { tool: "find_times", service: "x", stylist: "", date: "", start: "", name: "", appointment: "", after: "" };
    expect(await run(call)).toMatchObject({ ok: false, error: expect.stringContaining("Hand the chat to staff") });
  });
});
