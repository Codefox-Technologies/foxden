import { parseClassifyAnswers } from "@codefox/shared/ai/backend.ts";
import type { ClassifyAnswer, ClassifyQuestion } from "@codefox/shared/ai/core.ts";
import type { TokenUsage } from "./pricing";
import type { ProviderConfig } from "./service";

/**
 * The gateway's one call to a System One classifier — TypeSafe's Jev,
 * `POST <base>/systemone` with `{ model, state, questions }`.
 *
 * Its own adapter rather than a third branch in `service.ts`: this is not a
 * chat dialect. There is no prompt, no output budget and no text; a state and
 * a set of typed questions go in, one typed answer per question comes out.
 *
 * **Never retries, and fails fast.** Callers are realtime (Agent Assist mid-
 * call); a 429 is reported as `upstream_rate_limited` with the vendor's
 * `retry-after` passed back to the caller to honour, and a hung call is cut at
 * {@link SYSTEMONE_TIMEOUT_MS}. One gateway call is one vendor call, the same
 * rule `service.ts` keeps with `maxRetries: 0`.
 *
 * **Privacy:** every failure is a fixed, code-shaped message. The vendor's
 * error body — which can echo the state, i.e. a live transcript — is never
 * read into an Error, and nothing here logs.
 */

/** Jev's upstream budget. Realtime callers would rather skip a beat than wait. */
export const SYSTEMONE_TIMEOUT_MS = 5_000;

export type ClassifierErrorCode =
  | "upstream_rate_limited"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_malformed"
  | `upstream_${number}`;

export class ClassifierUpstreamError extends Error {
  constructor(
    readonly code: ClassifierErrorCode,
    /** A 429's `retry-after`, only when it is a plain seconds count. */
    readonly retryAfter?: string,
  ) {
    super(code);
    this.name = "ClassifierUpstreamError";
  }
}

export interface ClassifyInput {
  state: unknown;
  questions: Record<string, ClassifyQuestion>;
}

export interface ClassifyUpstreamResult {
  answers: Record<string, ClassifyAnswer>;
  /** Output tokens are metered (the vendor reports them) and priced at zero. */
  usage: TokenUsage;
  latencyMs: number;
}

export interface ClassifyOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const RETRY_AFTER_SECONDS = /^\d{1,5}$/;

function tokenCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

export async function classifyViaSystemOne(
  config: ProviderConfig,
  model: string,
  input: ClassifyInput,
  { timeoutMs = SYSTEMONE_TIMEOUT_MS, fetchImpl = fetch }: ClassifyOptions = {},
): Promise<ClassifyUpstreamResult> {
  const startedAt = Date.now();

  let resp: Response;
  try {
    resp = await fetchImpl(`${config.baseUrl.replace(/\/+$/, "")}/systemone`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model, state: input.state, questions: input.questions }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // AbortSignal.timeout rejects with a DOMException named TimeoutError;
    // anything else (DNS, reset, undici's "fetch failed") is transport.
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    throw new ClassifierUpstreamError(name === "TimeoutError" || name === "AbortError" ? "upstream_timeout" : "upstream_unreachable");
  }

  if (!resp.ok) {
    // Drain without reading: the body may echo the state.
    await resp.body?.cancel().catch(() => {});
    if (resp.status === 429) {
      const retryAfter = resp.headers.get("retry-after")?.trim();
      throw new ClassifierUpstreamError(
        "upstream_rate_limited",
        retryAfter && RETRY_AFTER_SECONDS.test(retryAfter) ? retryAfter : undefined,
      );
    }
    throw new ClassifierUpstreamError(`upstream_${resp.status}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(await resp.text());
  } catch (error) {
    const name = error instanceof Error || error instanceof DOMException ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") throw new ClassifierUpstreamError("upstream_timeout");
    throw new ClassifierUpstreamError("upstream_malformed");
  }

  const record = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
  // Exactly the requested ids, each of its question's type — the same rule
  // the shared client applies to this gateway's own reply.
  const answers = parseClassifyAnswers(input.questions, record.answers);
  if (!answers) throw new ClassifierUpstreamError("upstream_malformed");

  const usage = (typeof record.usage === "object" && record.usage !== null ? record.usage : {}) as Record<string, unknown>;
  return {
    answers,
    usage: {
      // Absent counters meter as zero rather than failing an answered call —
      // the same choice `service.ts` makes for a vendor that omits usage.
      inputTokens: tokenCount(usage.input_tokens),
      outputTokens: tokenCount(usage.output_tokens),
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
    },
    latencyMs: Date.now() - startedAt,
  };
}
