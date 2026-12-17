// ============================================================
// One chat completion from the business's own AI provider (bring your
// own key, stored encrypted on ai_configs — migration 029; more
// providers and a server address in 065).
//
// Plain fetch, no SDK. Anthropic has its own API; OpenAI, Groq, NVIDIA
// Gemini and a local Ollama server all speak the OpenAI chat-completions format,
// so they share one call with a different address. A timeout keeps a slow
// provider from holding the webhook's `after()` work open; any failure
// throws `AiProviderError`, which the runner turns into a handoff to
// staff (never a silent drop, never a made-up reply).
// ============================================================

import type { ChatTurn } from "./model";

export const AI_PROVIDERS = ["anthropic", "openai", "gemini", "groq", "nvidia", "ollama"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

interface ProviderInfo {
  /** Suggested model; any model id the account can use may be typed. */
  model: string;
  /** Fixed API address; null = the business enters its own (Ollama). */
  baseUrl: string | null;
  /** Ollama on your own server needs no key. */
  needsKey: boolean;
  /** Whether to ask for a JSON object (`response_format`). */
  jsonMode: boolean;
  timeoutMs: number;
  /** Chat-completions path under baseUrl; default "/v1/chat/completions". */
  chatPath?: string;
}

export const PROVIDERS: Record<AiProvider, ProviderInfo> = {
  anthropic: { model: "claude-haiku-5-5", baseUrl: "https://api.anthropic.com", needsKey: true, jsonMode: false, timeoutMs: 20_000 },
  openai: { model: "gpt-4o-mini", baseUrl: "https://api.openai.com", needsKey: true, jsonMode: true, timeoutMs: 20_000 },
  // Google's OpenAI-compatible endpoint (key from aistudio.google.com).
  // flash-lite answers a booking turn in ~2–5 s; gemini-2.5-* is closed
  // to new keys (404 "no longer available to new users").
  gemini: {
    model: "gemini-3.5-flash-lite",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    chatPath: "/chat/completions",
    needsKey: true,
    jsonMode: true,
    // Room for the fallback model (gemini-3.5-flash thinks for 10–35 s).
    timeoutMs: 45_000,
  },
  groq: { model: "llama-3.3-70b-versatile", baseUrl: "https://api.groq.com/openai", needsKey: true, jsonMode: true, timeoutMs: 20_000 },
  // Not every NVIDIA-hosted model accepts response_format; the prompt
  // already asks for JSON and parseModelReply hands off on anything else.
  nvidia: { model: "meta/llama-3.3-70b-instruct", baseUrl: "https://integrate.api.nvidia.com", needsKey: true, jsonMode: false, timeoutMs: 30_000 },
  // A local model on modest hardware can take a while to answer.
  ollama: { model: "llama3.2", baseUrl: null, needsKey: false, jsonMode: true, timeoutMs: 60_000 },
};

/** Suggested models per provider (kept for existing callers). */
export const DEFAULT_MODELS: Record<AiProvider, string> = Object.fromEntries(
  AI_PROVIDERS.map((p) => [p, PROVIDERS[p].model]),
) as Record<AiProvider, string>;

/** What the Ollama address field suggests. */
export const OLLAMA_DEFAULT_URL = "http://localhost:11434";
export const BASE_URL_MAX = 200;

// Room for the answer *and* a reasoning model's hidden thinking (e.g.
// gpt-oss on Groq), which counts against max_tokens. At 600 the thinking
// after a long booking-tool result used the budget up and the JSON was
// cut off mid-object. Replies themselves are capped far lower (MAX_REPLY).
const MAX_TOKENS = 2000;

export class AiProviderError extends Error {}

export function isAiProvider(v: unknown): v is AiProvider {
  return typeof v === "string" && (AI_PROVIDERS as readonly string[]).includes(v);
}

/**
 * Check a server address typed for Ollama. Returns the cleaned address
 * (no trailing slash or `/v1`) or null.
 *
 * Private and local addresses are allowed on purpose: Ollama normally
 * runs on the same machine or the local network. Cloud metadata
 * addresses are refused so the setting can't be used to read the
 * server's own credentials, and only http(s) without a user/password
 * part is accepted. Only owners/admins can set it (api/ai/settings).
 */
export function checkBaseUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > BASE_URL_MAX) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (/^169\.254\./.test(host) || host === "metadata.google.internal" || host === "metadata" || host.startsWith("fd00:ec2:")) {
    return null;
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  return `${url.protocol}//${url.host}${path}`;
}

const MAX_RATE_RETRIES = 3;
/**
 * Longest single wait for a 429. A per-minute token cap (Groq's free
 * tier: 8,000 tokens a minute, and one booking reply is two or three
 * calls of ~4,000 tokens each) asks for waits of 20–60 s; at the old 20 s
 * cap the second call of a reply gave up and the customer got no answer
 * at all. A minute always clears a per-minute cap. A per-DAY cap asks for
 * minutes or hours and still fails fast. The self-hosted server (Docker,
 * standalone output) doesn't cut `after()` work off at maxDuration.
 */
const MAX_RETRY_WAIT_MS = 60_000;

/**
 * Pauses before asking an overloaded provider again (500/502/503/504 —
 * Gemini: "currently experiencing high demand"). Those spikes pass in
 * seconds, and giving up at once left the customer with no reply. After
 * the last one the sibling model below is tried.
 */
const OVERLOAD_WAITS_MS = [1_000, 3_000];
const isOverloaded = (status: number) => [500, 502, 503, 504].includes(status);

/**
 * Groq counts the per-day token cap (free tier: 200,000) per model, and a
 * reply is two or three calls of ~4,500 tokens — so one model runs out
 * after a few dozen customer messages, and every chat after that went
 * unanswered until the window rolled over. When the configured model is
 * rate limited for longer than we can wait, answer with its sibling,
 * which has its own quota. Same family, same JSON-action behaviour.
 */
export const RATE_LIMIT_FALLBACK: Partial<Record<AiProvider, Record<string, string>>> = {
  // Gemini's free tier also counts requests per model per day.
  gemini: {
    "gemini-3.5-flash-lite": "gemini-3.5-flash",
    "gemini-3.5-flash": "gemini-3.5-flash-lite",
  },
  groq: {
    "openai/gpt-oss-120b": "openai/gpt-oss-20b",
    "openai/gpt-oss-20b": "openai/gpt-oss-120b",
  },
};

/**
 * How long a 429 asks us to wait, in ms: the provider's "try again in
 * 1m2.5s" / "in 3.87s" wording, else a Retry-After header in seconds;
 * null when neither says.
 */
export function retryAfterMs(message: string, header: string | null): number | null {
  const m = /try again in\s+(?:(\d+)m)?\s*(?:([\d.]+)s)?/i.exec(message);
  if (m && (m[1] || m[2])) return Math.ceil((Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)) * 1000);
  const secs = Number(header);
  return header && Number.isFinite(secs) ? secs * 1000 : null;
}

function isToolUseFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: unknown; message?: unknown };
  return (
    e.code === "tool_use_failed" ||
    e.code === "output_parse_failed" ||
    // gpt-oss-20b: "Parsing failed. The model generated output that could
    // not be parsed." — same recovery: use failed_generation, else ask again.
    (typeof e.message === "string" && /called a tool|parsing failed|could not be parsed/i.test(e.message))
  );
}

/**
 * A native function call the provider refused, as our plain JSON action:
 * {"name": "find_times", "arguments": {...}} (arguments may be a JSON
 * string, the name may carry a "functions." prefix) →
 * {"action": "find_times", ...}. Text that already holds a JSON object is
 * returned as it is — parseModelReply reads it, and hands anything
 * unusable to staff. Null when there is nothing to use.
 */
export function actionFromToolCall(generation: string): string | null {
  const text = generation.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    const call = (Array.isArray(parsed) ? parsed[0] : parsed) as { name?: unknown; arguments?: unknown; parameters?: unknown } | null;
    if (call && typeof call.name === "string") {
      const raw = call.arguments ?? call.parameters ?? {};
      const args = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
      const action = call.name.slice(call.name.lastIndexOf(".") + 1);
      return JSON.stringify({ ...(args && typeof args === "object" ? args : {}), action });
    }
  } catch {
    // not one JSON value: fall through
  }
  return text.includes("{") ? text : null;
}

export async function complete({
  provider,
  model,
  apiKey,
  baseUrl,
  system,
  turns,
}: {
  provider: AiProvider;
  model: string;
  apiKey: string;
  /** Ollama's server address (checkBaseUrl); ignored by the hosted providers. */
  baseUrl?: string | null;
  system: string;
  turns: ChatTurn[];
}): Promise<string> {
  const info = PROVIDERS[provider];
  const signal = AbortSignal.timeout(info.timeoutMs);
  const name = provider.charAt(0).toUpperCase() + provider.slice(1);
  try {
    if (provider === "anthropic") {
      const res = await fetch(`${info.baseUrl}/v1/messages`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: MAX_TOKENS, system, messages: turns }),
      });
      const data = (await res.json().catch(() => null)) as { content?: { type: string; text?: string }[]; error?: { message?: string } } | null;
      if (!res.ok) throw new AiProviderError(`Anthropic ${res.status}: ${data?.error?.message ?? "request failed"}`);
      return (data?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
    }

    const base = info.baseUrl ?? checkBaseUrl(baseUrl ?? OLLAMA_DEFAULT_URL);
    if (!base) throw new AiProviderError(`${name}: the server address isn't valid`);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;
    let activeModel = model;
    const once = async (jsonMode: boolean) => {
      const res = await fetch(`${base}${info.chatPath ?? "/v1/chat/completions"}`, {
        method: "POST",
        signal: AbortSignal.timeout(info.timeoutMs),
        headers,
        // No redirects: a redirect could point the request somewhere the
        // address check never saw.
        redirect: "error",
        body: JSON.stringify({
          model: activeModel,
          max_tokens: MAX_TOKENS,
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
          messages: [{ role: "system", content: system }, ...turns],
        }),
      });
      // Gemini wraps its errors in a one-item array: [{"error": {...}}].
      const raw: unknown = await res.json().catch(() => null);
      const data = (Array.isArray(raw) ? raw[0] : raw) as {
        choices?: { message?: { content?: string } }[];
        error?: { message?: string; code?: string; failed_generation?: string } | string;
      } | null;
      return { res, data };
    };
    // Rate limited (429, e.g. Groq's free tier: a few thousand tokens a
    // minute): wait as long as the provider asks and try again, rather than
    // handing a customer to staff for a pause of a few seconds. Bounded so
    // a webhook (60 s max) never hangs: each wait ≤ MAX_RETRY_WAIT_MS, at
    // most MAX_RATE_RETRIES times.
    const post = async (jsonMode: boolean) => {
      let attempt = await once(jsonMode);
      for (let i = 0; i < MAX_RATE_RETRIES && attempt.res.status === 429; i++) {
        const msg = typeof attempt.data?.error === "string" ? attempt.data.error : (attempt.data?.error?.message ?? "");
        const wait = retryAfterMs(msg, attempt.res.headers.get("retry-after"));
        if (wait === null || wait > MAX_RETRY_WAIT_MS) break;
        await new Promise((r) => setTimeout(r, wait + 250));
        attempt = await once(jsonMode);
      }
      for (const wait of OVERLOAD_WAITS_MS) {
        if (!isOverloaded(attempt.res.status)) break;
        await new Promise((r) => setTimeout(r, wait));
        attempt = await once(jsonMode);
      }
      // Still limited (a per-day cap) or overloaded: switch to the sibling
      // model for the rest of this call, once.
      const fallback = RATE_LIMIT_FALLBACK[provider]?.[activeModel];
      if ((attempt.res.status === 429 || isOverloaded(attempt.res.status)) && fallback && activeModel === model) {
        console.warn(`[ai-chat] ${model} unavailable (${attempt.res.status}); answering with ${fallback}`);
        activeModel = fallback;
        attempt = await once(jsonMode);
      }
      return attempt;
    };

    let { res, data } = await post(info.jsonMode);
    // JSON mode: Groq refuses (400 json_validate_failed) an answer that
    // isn't one clean JSON object. When it hands back what the model wrote
    // (two objects, text around it…) use that — parseModelReply copes, and
    // turns anything unusable into a handoff. When it hands back nothing
    // (seen with reasoning models like gpt-oss), ask once more without JSON
    // mode rather than failing the reply; the prompt still asks for JSON.
    if (!res.ok && typeof data?.error === "object" && data.error.code === "json_validate_failed") {
      if (data.error.failed_generation) return data.error.failed_generation;
      ({ res, data } = await post(false));
    }
    // gpt-oss sometimes writes an action as a native function call although
    // no tools are offered; Groq refuses it (400 tool_use_failed, "Tool
    // choice is none, but model called a tool") — and before this, the
    // customer got no reply at all. What the model wrote comes back in
    // failed_generation: use it as the action it meant. With nothing
    // usable, ask once more (without JSON mode, as above).
    for (let i = 0; i < 2 && !res.ok && isToolUseFailure(data?.error); i++) {
      const generation = typeof data?.error === "object" ? data.error.failed_generation : undefined;
      const action = generation ? actionFromToolCall(generation) : null;
      if (action) return action;
      ({ res, data } = await post(false));
    }
    if (!res.ok) {
      const msg = typeof data?.error === "string" ? data.error : data?.error?.message;
      throw new AiProviderError(`${name} ${res.status}: ${msg ?? "request failed"}`);
    }
    return data?.choices?.[0]?.message?.content ?? "";
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    throw new AiProviderError(err instanceof Error ? err.message : "AI request failed");
  }
}
