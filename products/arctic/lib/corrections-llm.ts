import { retryDelayMs } from "@codefox/shared/jobs/retry.ts";
import type { RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import type { CorrectionLlmConfig } from "./corrections-config";
import { parseCorrections, type CorrectionCandidate } from "./corrections-engine";

/**
 * One window at a time, so the batch never competes with live speech-to-text. Timeouts, network errors, 429
 * and 5xx retry; a 4xx or a malformed answer does not, because at temperature 0 the same answer comes back.
 * Transcript text goes only into the request to `config.url`, never into a log or an error.
 */

/** One attempt's retry budget. A busy local server recovers in seconds, not minutes. */
const CORRECTIONS_RETRY: RetryPolicy = { baseMs: 2_000, factor: 2, capMs: 8_000, maxAttempts: 3 };

type CorrectionLlmErrorKind = "network" | "timeout" | "status" | "bad_json";

class CorrectionLlmError extends Error {
  kind: CorrectionLlmErrorKind;
  status?: number;
  retryable: boolean;

  constructor(kind: CorrectionLlmErrorKind, message: string, opts: { status?: number; retryable?: boolean } = {}) {
    super(message);
    this.name = "CorrectionLlmError";
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
  }
}

/** Accepts a bare base, one ending in `/v1`, or the full path. */
function chatCompletionsUrl(base: string): string {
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
