import { afterEach, describe, expect, it, vi } from "vitest";
import { AiProviderError, actionFromToolCall, checkBaseUrl, complete } from "./provider";

describe("checkBaseUrl", () => {
  it("accepts local and LAN Ollama addresses, cleaned", () => {
    expect(checkBaseUrl("http://localhost:11434/")).toBe("http://localhost:11434");
    expect(checkBaseUrl(" http://192.168.1.20:11434/v1 ")).toBe("http://192.168.1.20:11434");
    expect(checkBaseUrl("https://ollama.example.com/proxy/")).toBe("https://ollama.example.com/proxy");
  });

  it("refuses metadata addresses, credentials, other schemes and junk", () => {
    for (const bad of [
      "http://169.254.169.254/latest",
      "http://metadata.google.internal",
      "http://[fd00:ec2::254]",
      "http://user:pw@localhost:11434",
      "file:///etc/passwd",
      "ftp://host",
      "http://host/?x=1",
      "not a url",
      "",
      42,
      `http://h/${"a".repeat(300)}`,
    ]) {
      expect(checkBaseUrl(bad)).toBeNull();
    }
  });
});

describe("complete (OpenAI-compatible providers)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits and retries when the provider is rate limited (429), then answers", async () => {
    const limited = () =>
      new Response(JSON.stringify({ error: { message: "Rate limit reached ... Please try again in 0.05s. Need more tokens?" } }), { status: 429 });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"hi"}' } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "q" }] });
    expect(out).toBe('{"reply":"hi"}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up on a long or repeated rate limit instead of hanging", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Please try again in 0.05s" } }), { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "q" }] })).rejects.toThrow(/429/);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(4);
    const long = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Please try again in 2m30s" } }), { status: 429 }));
    vi.stubGlobal("fetch", long);
    await expect(complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "q" }] })).rejects.toThrow(/429/);
    expect(long).toHaveBeenCalledTimes(1);
  });

  it("answers with the sibling gpt-oss model when Groq's daily cap blocks the configured one", async () => {
    const daily = () =>
      new Response(JSON.stringify({ error: { message: "tokens per day (TPD): Limit 200000. Please try again in 18m53.5s." } }), { status: 429 });
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) =>
      JSON.parse(init.body as string).model === "openai/gpt-oss-20b"
        ? new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"hi"}' } }] }), { status: 200 })
        : daily(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "openai/gpt-oss-120b", apiKey: "k", system: "s", turns: [{ role: "user", content: "q" }] });
    expect(out).toBe('{"reply":"hi"}');
    expect(fetchMock.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string).model)).toEqual([
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
    ]);

    // Both out of quota → one try each, then the error (no loop between them).
    const both = vi.fn(async () => daily());
    vi.stubGlobal("fetch", both);
    await expect(
      complete({ provider: "groq", model: "openai/gpt-oss-120b", apiKey: "k", system: "s", turns: [{ role: "user", content: "q" }] }),
    ).rejects.toThrow(/429/);
    expect(both).toHaveBeenCalledTimes(2);
  });

  const ok = (content: string) =>
    vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 }));

  it("calls Groq with the key and JSON mode", async () => {
    const fetchMock = ok('{"reply":"hi"}');
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "m", apiKey: "gsk_x", system: "s", turns: [{ role: "user", content: "q" }] });
    expect(out).toBe('{"reply":"hi"}');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer gsk_x");
    expect(JSON.parse(String(init.body)).response_format).toEqual({ type: "json_object" });
  });

  it("asks again when the provider is overloaded, then tries the sibling model", async () => {
    vi.useFakeTimers();
    try {
      const busy = () => new Response(JSON.stringify([{ error: { code: 503, message: "high demand" } }]), { status: 503 });
      const answer = () => new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), { status: 200 });
      const ask = async (fetchMock: ReturnType<typeof vi.fn>) => {
        vi.stubGlobal("fetch", fetchMock);
        const out = complete({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "k", system: "s", turns: [] });
        await vi.runAllTimersAsync();
        expect(await out).toBe("hi");
        return fetchMock.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).model);
      };
      const lite = "gemini-3.5-flash-lite";
      expect(await ask(vi.fn().mockImplementationOnce(async () => busy()).mockImplementation(async () => answer()))).toEqual([lite, lite]);
      expect(
        await ask(vi.fn(async (_u: string, init: RequestInit) => (JSON.parse(String(init.body)).model === lite ? busy() : answer()))),
      ).toEqual([lite, lite, lite, "gemini-3.5-flash"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls Gemini at Google's OpenAI-compatible address with the key and JSON mode", async () => {
    const fetchMock = ok('{"reply":"hi"}');
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "AIza_x", system: "s", turns: [{ role: "user", content: "q" }] });
    expect(out).toBe('{"reply":"hi"}');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer AIza_x");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("gemini-3.5-flash-lite");
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  it("reads Gemini's error from its one-item array", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([{ error: { code: 404, message: "This model is no longer available to new users." } }]), { status: 404 })),
    );
    await expect(complete({ provider: "gemini", model: "x", apiKey: "k", system: "s", turns: [] })).rejects.toThrow(
      "Gemini 404: This model is no longer available to new users.",
    );
  });

  it("calls NVIDIA without JSON mode", async () => {
    const fetchMock = ok("x");
    vi.stubGlobal("fetch", fetchMock);
    await complete({ provider: "nvidia", model: "m", apiKey: "nvapi-x", system: "s", turns: [] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(JSON.parse(String(init.body)).response_format).toBeUndefined();
  });

  it("calls a local Ollama server at its address, with no key and no redirects", async () => {
    const fetchMock = ok("x");
    vi.stubGlobal("fetch", fetchMock);
    await complete({ provider: "ollama", model: "llama3.2", apiKey: "", baseUrl: "http://10.0.0.5:11434", system: "s", turns: [] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://10.0.0.5:11434/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    expect(init.redirect).toBe("error");
  });

  it("uses Groq's failed JSON generation instead of failing the reply", async () => {
    const failed = '{"reply":"Hi"} {"reply":"again"}';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { message: "Failed to validate JSON.", code: "json_validate_failed", failed_generation: failed } }),
          { status: 400 },
        ),
      ),
    );
    const out = await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [] });
    expect(out).toBe(failed);
    // Nothing usable handed back: one retry without JSON mode.
    const retry = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: "json_validate_failed", message: "x", failed_generation: "" } }), { status: 400 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"ok"}' } }] }), { status: 200 }));
    vi.stubGlobal("fetch", retry);
    expect(await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [] })).toBe('{"reply":"ok"}');
    expect(retry).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String((retry.mock.calls[1] as unknown as [string, RequestInit])[1].body)).response_format).toBeUndefined();
    // Any other 400 is still an error.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400 })));
    await expect(complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [] })).rejects.toThrow("Groq 400: bad model");
  });

  it("refuses a bad Ollama address and reports provider errors", async () => {
    vi.stubGlobal("fetch", vi.fn());
    await expect(
      complete({ provider: "ollama", model: "m", apiKey: "", baseUrl: "http://169.254.169.254", system: "s", turns: [] }),
    ).rejects.toBeInstanceOf(AiProviderError);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "model not found" }), { status: 404 })));
    await expect(
      complete({ provider: "ollama", model: "m", apiKey: "", baseUrl: "http://localhost:11434", system: "s", turns: [] }),
    ).rejects.toThrow("Ollama 404: model not found");
  });
});

describe("actionFromToolCall (gpt-oss native tool calls Groq refused)", () => {
  it("turns a function call into the plain JSON action", () => {
    const out = actionFromToolCall('{"name":"find_times","arguments":{"service":"Consultation","date":"2026-12-16","time":"12:50"}}');
    expect(JSON.parse(out!)).toEqual({ action: "find_times", service: "Consultation", date: "2026-12-16", time: "12:50" });
  });
  it("reads string arguments and a functions. prefix", () => {
    const out = actionFromToolCall('{"name":"functions.book","arguments":"{\\"start\\":\\"2026-12-16 12:30\\"}"}');
    expect(JSON.parse(out!)).toEqual({ action: "book", start: "2026-12-16 12:30" });
  });
  it("passes other JSON through and gives up on plain text", () => {
    expect(actionFromToolCall('{"reply":"Hi","handoff":false}')).toBe('{"reply":"Hi","handoff":false}');
    expect(actionFromToolCall("sorry")).toBeNull();
    expect(actionFromToolCall("")).toBeNull();
  });
});

describe("complete — refused native tool call", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses failed_generation as the action instead of failing the reply", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: { message: "Tool choice is none, but model called a tool", code: "tool_use_failed", failed_generation: '{"name":"my_appointments","arguments":{}}' },
        }),
        { status: 400 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "hi" }] });
    expect(JSON.parse(out)).toEqual({ action: "my_appointments" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("asks again when nothing usable came back", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "Tool choice is none, but model called a tool", code: "tool_use_failed" } }), { status: 400 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"ok","handoff":false}' } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "hi" }] });
    expect(out).toBe('{"reply":"ok","handoff":false}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it("asks again after 'Parsing failed' (gpt-oss-20b) instead of going silent", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: "Parsing failed. The model generated output that could not be parsed. Please adjust your prompt." } }),
          { status: 400 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{"reply":"ok","handoff":false}' } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await complete({ provider: "groq", model: "m", apiKey: "k", system: "s", turns: [{ role: "user", content: "hi" }] });
    expect(out).toBe('{"reply":"ok","handoff":false}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
