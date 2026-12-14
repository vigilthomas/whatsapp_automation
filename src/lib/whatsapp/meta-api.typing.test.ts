import { afterEach, describe, expect, it, vi } from "vitest";
import { sendTypingIndicator } from "./meta-api";

describe("sendTypingIndicator", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("marks the customer's message read with a text typing indicator", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendTypingIndicator({ phoneNumberId: "PN1", accessToken: "TOKEN", messageId: "wamid.ABC" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/PN1\/messages$/);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer TOKEN");
    expect(JSON.parse(init.body as string)).toEqual({
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.ABC",
      typing_indicator: { type: "text" },
    });
  });

  it("throws Meta's error message so the caller can log it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "Invalid message id" } }), { status: 400 })),
    );
    await expect(sendTypingIndicator({ phoneNumberId: "PN1", accessToken: "T", messageId: "x" })).rejects.toThrow(
      "Invalid message id",
    );
  });
});
