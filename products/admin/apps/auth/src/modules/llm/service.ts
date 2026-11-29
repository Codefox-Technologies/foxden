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
 * The gateway's own calls to the model vendors, with OUR keys, through the
 * suite's shared backends (`@codefox/shared/ai/vendor.ts`'s `chatBackendFor`),
 * held to `packages/shared/tests/ai-backend-conformance.test.ts`. No product
 * calls a vendor itself: this gateway is the suite's only way to a model. What
 * stays Admin's sits on top of them, in this file:
 *
 *  - the schema is inlined (`jsonSchemaInstruction`) and never sent natively,
 *    so the backend returns the model's text as it came and the product's
 *    `adminGatewayBackend` extracts it, exactly as before;
 *  - `EFFORT_MODELS` and `NO_SAMPLING_MODELS`, the gateway's own answers to
 *    which model takes which hint;
 *  - `providerCostMicroUsd`, read off a vendor's 2xx by a fetch wrapper
 *    (`observingFetch`), which also asks OpenRouter to report it;
 *  - one caller request is one vendor call (`NO_RETRY`), and the deadline
 *    scales with the output budget (`timeoutForOutputBudget`).
 *
 * Every thrown message is code-shaped (`safeErrorCode` inside the backend):
 * a 4xx body can echo a caller's transcript or CRM data, and it never reaches
 * an Error. A 2xx the contract refuses (a refusal, an empty answer) throws
 * {@link BilledUpstreamError}, which carries what the vendor billed so the
 * route meters it.
 */

export interface ProviderConfig {
  apiKey: string;
  baseUrl: string;
}

export interface GatewayCompletionRequest {
  system: string;
  user: string;
  maxTokens: number;
  tier: ModelTier;
  schema?: JsonSchemaSpec;
  /**
   * Sampling temperature (0–2); omit for the vendor default. Never sent to an
   * Anthropic model in `NO_SAMPLING_MODELS`, which refuses it.
   */
  temperature?: number;
  /**
   * Thinking depth. Sent only to an Anthropic model in `EFFORT_MODELS`; every
   * other model and vendor never sees it, so it is safe to set unconditionally.
   */
  effort?: Effort;
  /** A tool-use turn's history; replaces `user`. */
  messages?: ChatMessage[];
  /** The tools the model may call; the answer then carries `content` and `stopReason`. */
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /** Ask the vendor to cache the conversation's prefix (Anthropic's dialect; others cache on their own). */
  cache?: boolean;
}

export interface GatewayCompletionResult {
  text: string;
  usage: TokenUsage;
  latencyMs: number;
  /**
   * The model stopped at the token ceiling rather than finishing. The caller
   * asked for a budget, `clampMaxTokens` may well have lowered it to routing
   * policy, and nothing in the reply otherwise says so — a schema caller just
   * sees JSON that will not parse. Reported so the client can name the cause.
   */
  truncated: boolean;
  /**
   * What the vendor says this call cost, in integer micro-USD — set only by
   * vendors that report it (`providers.ts`, `reportsCost`).
   *
   * The alternative for an aggregator is a local rate table for models priced
   * by somebody else, which goes stale silently. `usage.ts` prefers our own
   * rate when the model has one and falls back to this, so a vendor-reported
   * number never overrides a rate we can audit.
   */
  providerCostMicroUsd?: number;
  /** Set when the request offered tools: the assistant turn as blocks. */
  content?: ChatBlock[];
  stopReason?: StopReason;
}

const TIMEOUT_FLOOR_MS = 60_000;
const TIMEOUT_CEILING_MS = 300_000;
const TIMEOUT_MS_PER_OUTPUT_TOKEN = 30;

/**
 * Upstream patience scales with the caller's (already-clamped) output budget:
 * a fixed 60s was fine while routing capped every tier at <=4096 tokens, but an
 * 8k-token notes write-up on a large model can legitimately generate for
 * minutes — aborting it here turns a slow success into a `failed` usage row
 * and a 502. 30ms/token is slower than any current model actually generates,
 * the floor means no budget ever waits less than the old 60s, and the
 * ceiling bounds a hung socket regardless of budget.
 *
 * Applies to every vendor, not just Anthropic: the six OpenAI-dialect vendors
 * are routable at the same budgets and a fixed 60s would abort them the same way.
 */
export function timeoutForOutputBudget(maxTokens: number): number {
  const scaled = TIMEOUT_FLOOR_MS + maxTokens * TIMEOUT_MS_PER_OUTPUT_TOKEN;
  return Math.min(TIMEOUT_CEILING_MS, scaled);
}

type FetchLike = typeof fetch;

/**
 * The Anthropic models that accept `output_config.effort` — GA, no beta header,
 * the same wire shape `@codefox/shared/ai`'s direct backend sends. Haiku 4.5
 * refuses it with a 400, and a 400 on a metered call is worse than the effort
 * being ignored, so this is an allowlist: a model added to `pricing.ts` gets no
 * effort until someone confirms it takes it (per Anthropic's model docs,
 * checked 2026-09-22; no live call was made). Sonnet 5.5 (default `high`) and
 * Haiku 5.5 (default `medium`) were added from their model overview pages,
 * checked 2026-10-21.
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
 * The Anthropic models that refuse sampling parameters. On these models, any
 * `temperature`, `top_p` or `top_k` other than the default returns a 400 (per
 * Anthropic's model pages and migration guides, checked 2026-10-21; no live
 * call was made). Corsac, Pampas and Fennec all send a temperature through
 * this gateway, so routing any of them here would fail every call. Admin
 * therefore never forwards one to these models. The request only ever carries
 * `temperature`, but `top_p` and `top_k` must be dropped here too if they are
 * added. Like `EFFORT_MODELS`, a dropped hint is better than a vendor 400 on a
 * metered call.
 *
 * The shared backends forward whatever temperature they are handed, so this
 * list is the gateway's own answer, applied before the call. Haiku 4.5
 * accepts sampling and is deliberately absent.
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
 * One request, one vendor call. A metered gateway with per-app daily call and
 * rolling-30-day spend caps must not turn one caller request into three
 * vendor charges against one usage row; Admin's own 429s are its limits, and
 * the caller decides whether to try again.
 */
const NO_RETRY: AiRetryPolicy = { attempts: 1, baseDelayMs: 0, maxDelayMs: 0, retryOn: [] };

/** What the vendor's 2xx said it billed, in either dialect, read before the backend judged the answer. */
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
  // Chat completions: cached input is a subset of prompt tokens, in OpenAI's
  // nested spelling or DeepSeek's flat one, the same rule as the backend's.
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
 * The fetch the backend calls through: it adds OpenRouter's cost request to
 * the body (`reportsCost`), and keeps what a 2xx said about usage and cost
 * for the two things the shared backend does not return. It reads a clone,
 * so the backend sees the response untouched.
 */
function observingFetch(fetchImpl: FetchLike, askForCost: boolean): { fetch: FetchLike; observed: () => Observed | null } {
  let observed: Observed | null = null;
  const wrapped: FetchLike = async (input, init) => {
    let body = init?.body;
    if (askForCost && typeof body === "string") {
      // Opt-in accounting, sent only to a vendor that documents it.
      body = JSON.stringify({ ...(JSON.parse(body) as object), usage: { include: true } });
    }
    const response = await fetchImpl(input, { ...init, body });
    if (response.ok) {
      try {
        observed = observedUsage(JSON.parse(await response.clone().text()));
      } catch {
        // Not JSON: the backend names that itself (`<vendor>_unparseable_response`).
      }
    }
    return response;
  };
  return { fetch: wrapped, observed: () => observed };
}

/**
 * One completion call to `provider` for the resolved `model` (routing
 * policy's job, never the caller's), through the shared backend for that
 * provider's dialect.
 */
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
    // The schema travels in the prompt and never natively, for every vendor:
    // the product's own client extracts the object from the text it gets.
    system: request.schema ? request.system + jsonSchemaInstruction(request.schema.name, request.schema.schema) : request.system,
    user: request.user,
    maxTokens: request.maxTokens,
    tier: request.tier,
    ...(request.temperature !== undefined && !NO_SAMPLING_MODELS.has(model) ? { temperature: request.temperature } : {}),
    // Already gated on model support: only an Anthropic model in the allowlist.
    ...(anthropic && request.effort && EFFORT_MODELS.has(model) ? { effort: request.effort } : {}),
    timeoutMs: timeoutForOutputBudget(request.maxTokens),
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

/** One completion call against Anthropic's Messages API. `baseUrl` is the ORIGIN, as `providers.ts` stores it. */
export async function completeViaAnthropic(
  config: ProviderConfig,
  model: string,
  request: GatewayCompletionRequest,
  fetchImpl: FetchLike = fetch,
): Promise<GatewayCompletionResult> {
  return completeUpstream("anthropic", config, model, request, fetchImpl, false);
}

/**
 * One completion call against a vendor speaking OpenAI's
 * `/chat/completions`: Groq, xAI, Gemini's compatibility endpoint, DeepSeek,
 * Moonshot, OpenRouter. `baseUrl` already includes the vendor's version segment.
 */
export async function completeViaOpenAiCompatible(
  provider: Exclude<ChatProviderId, "anthropic">,
  config: ProviderConfig,
  model: string,
  request: GatewayCompletionRequest,
  fetchImpl: FetchLike = fetch,
  /** Ask the vendor to report what the call cost: see `reportsCost`. */
  requestCost = false,
): Promise<GatewayCompletionResult> {
  return completeUpstream(provider, config, model, request, fetchImpl, requestCost);
}

/**
 * Call whichever vendor serves `model`, in whichever dialect it speaks.
 *
 * The one place the estate turns a model id into an HTTP call. `route.ts`
 * resolves policy to a model and hands it here; nothing above this line knows
 * that Anthropic's API differs from everyone else's, and nothing below it
 * knows about routing policy or metering.
 */
export async function completeWithProvider(
  provider: ProviderSpec,
  config: ProviderConfig,
  model: string,
  request: GatewayCompletionRequest,
  fetchImpl: FetchLike = fetch,
): Promise<GatewayCompletionResult> {
  // A classifier vendor never gets a chat request — `systemone.ts` is its
  // only adapter. Routing already refuses this pairing; this is the last line,
  // so a future `kind` can never fall through to the OpenAI-dialect branch.
  const chatId = chatProviderId(provider);
  if (!chatId) throw new Error(`${provider.id}_not_a_chat_provider`);
  return completeUpstream(chatId, config, model, request, fetchImpl, provider.reportsCost ?? false);
}
