import { retryDelayMs } from "@codefox/shared/jobs/retry.ts";
import type { RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import type { CorrectionLlmConfig } from "./corrections-config";
import { parseCorrections, type CorrectionCandidate } from "./corrections-engine";

/**
 * The OpenAI-compatible client for the local transcript-correction model
 * (ARC-162). Plain fetch against `/v1/chat/completions`, one window per call,
 * strictly sequential: the correction batch is deliberately one request at a
 * time so it never competes with live STT for the box. The model server is the
 * CPU consumer; from this process's side a batch costs one in-flight prompt
 * and its waiting.
 *
 * Failures are typed (`CorrectionLlmError`) so the runner can log a window as
 * skipped and go on. Timeouts, network errors, 429 and 5xx retry on the shared
 * schedule (packages/shared/src/jobs/retry.ts); a 4xx or a malformed answer
 * does not: with temperature 0 the same bytes come back, and an attempt spent
 * re-reading them buys nothing.
 *
 * No transcript text appears anywhere in this file's control flow except as
 * the request body sent to `config.url` on the same box.
 */

/** One attempt's retry budget. A busy local server recovers in seconds, not minutes. */
export const CORRECTIONS_RETRY: RetryPolicy = { baseMs: 2_000, factor: 2, capMs: 8_000, maxAttempts: 3 };

export type CorrectionLlmErrorKind = "network" | "timeout" | "status" | "bad_json";

export class CorrectionLlmError extends Error {
  kind: CorrectionLlmErrorKind;
  /** HTTP status when kind is "status". */
  status?: number;
  /** Whether a retry could plausibly help (drives the runner's and our own retry loop). */
  retryable: boolean;

  constructor(kind: CorrectionLlmErrorKind, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "CorrectionLlmError";
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

/**
 * The chat-completions endpoint for a base URL. Liberal about what it accepts:
 * `http://127.0.0.1:11434` (Ollama) and `http://127.0.0.1:8080` (llama-server)
 * both become `/v1/chat/completions`; a base already ending in `/v1` or the
 * full path is taken as given, so an unusual port layout still works.
 */
export function chatCompletionsUrl(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

interface ChatResponse {
  choices?: Array<{ message?: { content?: unknown } }>;
}

async function onePost(
  cfg: CorrectionLlmConfig,
  body: { system: string; user: string },
  fetchImpl: typeof fetch,
): Promise<CorrectionCandidate[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(chatCompletionsUrl(cfg.url), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        temperature: 0,
        messages: [
          { role: "system", content: body.system },
          { role: "user", content: body.user },
        ],
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new CorrectionLlmError("timeout", `transcribe LLM timed out after ${cfg.timeoutMs}ms`, { retryable: true });
    }
    throw new CorrectionLlmError("network", `transcribe LLM unreachable: ${err instanceof Error ? err.message : "failed"}`, {
      retryable: true,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    throw new CorrectionLlmError("status", `transcribe LLM answered ${res.status}`, { status: res.status, retryable });
  }
  let payload: ChatResponse;
  try {
    payload = (await res.json()) as ChatResponse;
  } catch {
    throw new CorrectionLlmError("bad_json", "transcribe LLM sent a non-JSON body");
  }
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    throw new CorrectionLlmError("bad_json", "transcribe LLM answer has no message content");
  }
  try {
    return parseCorrections(content);
  } catch (err) {
    throw new CorrectionLlmError("bad_json", err instanceof Error ? err.message : "unparseable model answer");
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Correct one transcript window: POST it, parse the JSON array of candidate
 * replacements. Bounded retries on the retryable failures above, sequential
 * by construction (the caller awaits this one window at a time).
 */
export async function correctWindow(
  cfg: CorrectionLlmConfig,
  body: { system: string; user: string },
  fetchImpl: typeof fetch = fetch,
  retry: RetryPolicy = CORRECTIONS_RETRY,
): Promise<CorrectionCandidate[]> {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return await onePost(cfg, body, fetchImpl);
    } catch (err) {
      const retryable = err instanceof CorrectionLlmError && err.retryable;
      if (!retryable || attempt >= (retry.maxAttempts ?? 3)) throw err;
      await sleep(retryDelayMs(retry, attempt));
    }
  }
}
