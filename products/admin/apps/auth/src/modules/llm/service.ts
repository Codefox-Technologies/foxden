import { AiError, jsonSchemaInstruction } from "@codefox/shared/ai/core.ts";
import type {
  AiRetryPolicy,
  ChatBlock,
  ChatMessage,
  CompletionRequest,
  DetailedCompletion,
  Effort,
  JsonSchemaSpec,
  ModelTier,
  StopReason,
  ToolChoice,
  ToolSpec,
} from "@codefox/shared/ai/core.ts";
import { chatBackendFor } from "@codefox/shared/ai/vendor.ts";
import type { TokenUsage } from "./pricing";
import { BilledUpstreamError } from "./billed-error";
import { chatProviderId, SHARED_PROVIDER, type ChatProviderId, type ProviderSpec } from "./providers";

/**
 * The gateway's calls to the vendors, through the suite's shared backends (`@codefox/shared/ai/vendor.ts`).
 * Admin's own rules on top:
 * - the schema is put in the prompt (`jsonSchemaInstruction`), never sent natively, and the product extracts
 * the object;
 * - one caller request is one vendor call (`NO_RETRY`), and the deadline scales with the output budget.
 * Every thrown message is code-shaped: a vendor's 4xx body can echo a transcript or CRM data, and must never
 * reach an Error. A refused 2xx throws {@link BilledUpstreamError}, so the route still meters it.
 */

export interface ProviderConfig {
  apiKey: string;
  baseUrl: string;
}

interface GatewayCompletionRequest {
  system: string;
  user: string;
  maxTokens: number;
  tier: ModelTier;
  schema?: JsonSchemaSpec;
  /** 0 to 2; omit for the vendor default. Never sent to a model in `NO_SAMPLING_MODELS`. */
  temperature?: number;
  /** Sent only to a model in `EFFORT_MODELS`, so it is safe to set always. */
  effort?: Effort;
  messages?: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /** Anthropic's dialect only; other vendors cache on their own. */
  cache?: boolean;
  /**
   * When the route has already decided it (`vendorTimeoutMs`). Absent, {@link timeoutForOutputBudget} of
   * `maxTokens`.
   */
  timeoutMs?: number;
}

interface GatewayCompletionResult {
  text: string;
  usage: TokenUsage;
  latencyMs: number;
  /**
   * The model stopped at the token ceiling, which routing policy may have lowered. Reported because a schema
   * caller otherwise just sees JSON that will not parse.
   */
  truncated: boolean;
  /**
   * Integer micro-USD, only from vendors that report it (`providers.ts`, `reportsCost`). `usage.ts` prefers our
   * own rate, so this never overrides one we can audit.
   */
  providerCostMicroUsd?: number;
  content?: ChatBlock[];
  stopReason?: StopReason;
}

const TIMEOUT_FLOOR_MS = 60_000;
export const TIMEOUT_CEILING_MS = 300_000;
const TIMEOUT_MS_PER_OUTPUT_TOKEN = 30;

/**
 * Scales with the output budget: a fixed 60s would abort a long write-up that is only slow. 30ms a token is
 * slower than any current model, and the ceiling bounds a hung socket.
 */
export function timeoutForOutputBudget(maxTokens: number): number {
  const scaled = TIMEOUT_FLOOR_MS + maxTokens * TIMEOUT_MS_PER_OUTPUT_TOKEN;
  return Math.min(TIMEOUT_CEILING_MS, scaled);
}

/** What the answer needs to reach the caller once the vendor is done. */
const DEADLINE_MARGIN_MS = 5_000;
/** No vendor call is given less, however little the caller says it will wait. */
const VENDOR_TIMEOUT_FLOOR_MS = 5_000;

/**
 * A vendor call still running past the caller's `deadlineMs` finishes, is billed, and reaches nobody. So it
 * gets the shorter of the route's own budget and the caller's deadline less a margin, never less than five
 * seconds.
 */
export function vendorTimeoutMs(ownMs: number, deadlineMs: number | undefined): number {
  if (deadlineMs === undefined) return ownMs;
  return Math.max(VENDOR_TIMEOUT_FLOOR_MS, Math.min(ownMs, deadlineMs - DEADLINE_MARGIN_MS));
}

type FetchLike = typeof fetch;

/**
 * The Anthropic models that accept `output_config.effort`. An allowlist, because the others answer 400 on a
 * metered call: a new model gets no effort until somebody confirms it takes it.
 */
const EFFORT_MODELS: ReadonlySet<string> = new Set([
  "claude-fable-5",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-haiku-5-5",
]);

/**
 * The Anthropic models that answer 400 to any `temperature`, `top_p` or `top_k` but the default. Products do
 * send a temperature, so it is dropped here; `top_p` and `top_k` must be dropped too if they are ever added.
 * Haiku 4.5 accepts sampling and is deliberately absent.
 */
const NO_SAMPLING_MODELS: ReadonlySet<string> = new Set([
  "claude-fable-5",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-haiku-5-5",
]);

/**
 * One request, one vendor call: never turn one caller request into three charges against one usage row. The
 * caller decides whether to try again.
 */
const NO_RETRY: AiRetryPolicy = { attempts: 1, baseDelayMs: 0, maxDelayMs: 0, retryOn: [] };

/** Read before the backend judged the answer. */
interface Observed {
  usage: TokenUsage;
  providerCostMicroUsd?: number;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

function observedUsage(payload: unknown): Observed | null {
  if (typeof payload !== "object" || payload === null) return null;
  const usage = (payload as { usage?: Record<string, unknown> }).usage;
  if (typeof usage !== "object" || usage === null) return null;
  const cost = usage.cost;
  const providerCostMicroUsd =
    typeof cost === "number" && Number.isFinite(cost)
      ? // USD float to integer micro-USD, rounded half up: the same unit and
        // rounding as `pricing.ts`, so the two add up in one column.
        Math.max(0, Math.round(cost * 1_000_000))
      : undefined;
  const costField = providerCostMicroUsd === undefined ? {} : { providerCostMicroUsd };
  if ("input_tokens" in usage || "output_tokens" in usage) {
    // Anthropic: input excludes the cache classes already.
    return {
      usage: {
        inputTokens: count(usage.input_tokens),
        outputTokens: count(usage.output_tokens),
        cacheWriteTokens: count(usage.cache_creation_input_tokens),
        cacheReadTokens: count(usage.cache_read_input_tokens),
      },
      ...costField,
    };
  }
  // Chat completions: cached input is a subset of prompt tokens, in OpenAI's nested spelling or DeepSeek's flat
  // one. The same rule as the backend's.
  const prompt = count(usage.prompt_tokens);
  const details = usage.prompt_tokens_details as { cached_tokens?: unknown } | null | undefined;
  const cacheRead = count(usage.prompt_cache_hit_tokens) || count(details?.cached_tokens);
  return {
    usage: {
      inputTokens: Math.max(0, prompt - cacheRead),
      outputTokens: count(usage.completion_tokens),
      cacheWriteTokens: 0,
      cacheReadTokens: cacheRead,
    },
    ...costField,
  };
}

/**
 * Adds OpenRouter's cost request to the body and keeps what a 2xx said about usage and cost, which the shared
 * backend does not return. Reads a clone, so the backend sees the response untouched.
 */
function observingFetch(fetchImpl: FetchLike, askForCost: boolean): { fetch: FetchLike; observed: () => Observed | null } {
  let observed: Observed | null = null;
  const wrapped: FetchLike = async (input, init) => {
    let body = init?.body;
    if (askForCost && typeof body === "string") {
      // Sent only to a vendor that documents it.
      body = JSON.stringify({ ...(JSON.parse(body) as object), usage: { include: true } });
    }
    const response = await fetchImpl(input, { ...init, body });
    if (response.ok) {
      try {
        observed = observedUsage(JSON.parse(await response.clone().text()));
      } catch {
        // Not JSON: the backend names that itself.
      }
    }
    return response;
  };
  return { fetch: wrapped, observed: () => observed };
}

async function completeUpstream(
  provider: ChatProviderId,
  config: ProviderConfig,
  model: string,
  request: GatewayCompletionRequest,
  fetchImpl: FetchLike,
  requestCost: boolean,
): Promise<GatewayCompletionResult> {
  const shared = SHARED_PROVIDER[provider];
  const observer = observingFetch(fetchImpl, requestCost);
  const backend = chatBackendFor(shared, {
    apiKey: config.apiKey,
    models: { [request.tier]: model },
    baseUrl: config.baseUrl,
    fetchImpl: observer.fetch,
    retry: NO_RETRY,
  });
  const anthropic = provider === "anthropic";
  const upstream: CompletionRequest = {
    // In the prompt and never natively, for every vendor: the product's client extracts the object from the text.
    system: request.schema ? request.system + jsonSchemaInstruction(request.schema.name, request.schema.schema) : request.system,
    user: request.user,
    maxTokens: request.maxTokens,
    tier: request.tier,
    ...(request.temperature !== undefined && !NO_SAMPLING_MODELS.has(model) ? { temperature: request.temperature } : {}),
    ...(anthropic && request.effort && EFFORT_MODELS.has(model) ? { effort: request.effort } : {}),
    timeoutMs: request.timeoutMs ?? timeoutForOutputBudget(request.maxTokens),
    ...(request.messages ? { messages: request.messages } : {}),
    ...(request.tools ? { tools: request.tools, ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}) } : {}),
    ...(request.cache ? { cache: true } : {}),
  };

  let result: DetailedCompletion;
  try {
    result = await backend.completeDetailed!(upstream);
  } catch (err) {
    if (!(err instanceof AiError)) throw err;
    // DeepSeek's codes stay `deepseek_*`, never `openai-compatible_*`.
    const code = shared === provider ? err.message : err.message.replace(/^openai-compatible_/, `${provider}_`);
    const billed = observer.observed();
    if (billed) throw new BilledUpstreamError(code, billed.usage, billed.providerCostMicroUsd);
    throw new Error(code);
  }

  const cost = observer.observed()?.providerCostMicroUsd;
  return {
    text: result.text,
    usage: result.usage,
    latencyMs: result.latencyMs,
    truncated: result.truncated ?? false,
    ...(cost !== undefined ? { providerCostMicroUsd: cost } : {}),
    ...(result.content ? { content: result.content, stopReason: result.stopReason } : {}),
  };
}

export async function completeWithProvider(
  provider: ProviderSpec,
  config: ProviderConfig,
  model: string,
  request: GatewayCompletionRequest,
  fetchImpl: FetchLike = fetch,
): Promise<GatewayCompletionResult> {
  // Routing already refuses an embedding vendor; this last line keeps a future `kind` from falling through to
  // the OpenAI branch.
  const chatId = chatProviderId(provider);
  if (!chatId) throw new Error(`${provider.id}_not_a_chat_provider`);
  return completeUpstream(chatId, config, model, request, fetchImpl, provider.reportsCost ?? false);
}
