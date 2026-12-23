/** No network, env or `server-only` here: Next, plain Node workers and tests import it. */

/** `fast` = titles/chat, `best` = analysis, `realtime` = live in-call assist, routed independently. */
export type ModelTier = "fast" | "best" | "realtime";

export interface JsonSchemaSpec {
  name: string;
  schema: object;
}

/** Thinking depth, sent as the Messages API's `output_config.effort`. Unset leaves the provider's default. */
export type Effort = "low" | "medium" | "high";

/** A function the model may call: a name, what it does, and a JSON Schema for its one object argument. */
export interface ToolSpec {
  name: string;
  description?: string;
  inputSchema: object;
}

/** `auto`: the model decides; `any`: it must call some tool; `tool`: it must call this one. */
export type ToolChoice = { type: "auto" } | { type: "any" } | { type: "tool"; name: string };

/**
 * One piece of a turn. A user's reply carries one `tool_result` per `tool_use`, matched by id. Each backend maps
 * this shape to its own dialect.
 */
export type ChatBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; toolUseId: string; content: string; isError?: boolean };

export interface ChatMessage {
  role: "user" | "assistant";
  content: string | ChatBlock[];
}

/** Why a turn ended, the same for every provider. */
export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "other";

export interface CompletionRequest {
  system: string;
  /** The user turn. With {@link CompletionRequest.messages} given it is unused. */
  user: string;
  /** The whole conversation so far; it replaces `user`. The caller owns the history and sends it back each turn. */
  messages?: ChatMessage[];
  /** Tools the model may call this turn. The answer then carries {@link DetailedCompletion.toolCalls}. */
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /**
   * Ask the provider to cache the prefix (system, tools, conversation up to its last block). A dialect that caches
   * on its own ignores it.
   */
  cache?: boolean;
  maxTokens: number;
  tier: ModelTier;
  schema?: JsonSchemaSpec;
  temperature?: number;
  effort?: Effort;
  signal?: AbortSignal;
  /** Overrides the backend's default timeout for this call only. */
  timeoutMs?: number;
  /** The calling product's own user id. Only Admin's gateway reads it, for the usage row; it never reaches a vendor. */
  externalUserId?: string;
  /**
   * Admin's gateway only: the caller's own id for this work. Give the same id when asking again for the same draft,
   * and Admin answers from what it did rather than billing twice. Absent, one is made per call.
   */
  requestId?: string;
  /**
   * Admin's gateway only, with the caller's own {@link requestId}: keep the answer briefly for a repeat. Absent,
   * Admin keeps nothing and a repeat gets `in_progress` or `duplicate_request`. Send it only when the same work may
   * be asked again.
   */
  keepForRepeat?: boolean;
}

/** What a call cost. Backends that cannot report usage report zeros, never an estimate. */
export interface DetailedCompletion {
  text: string;
  provider: string;
  /** "" when the backend will not say. */
  model: string;
  latencyMs: number;
  usage: { inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number };
  truncated?: boolean;
  /**
   * Set when the request carried `tools`: the assistant turn, ready to append to `messages`. `text` may be empty on
   * a turn that only calls tools.
   */
  content?: ChatBlock[];
  stopReason?: StopReason;
  /**
   * Admin's gateway only: whether an owner marked the answering model as evaluated for this app and tier. A product
   * that withholds on it must read absent as "not evaluated".
   */
  evaluated?: boolean;
  /** Admin's gateway only: the cost in micro-USD (1,000,000 = $1). Absent is "not known", never free. */
  costMicroUsd?: number;
}

/** A finite, non-negative number of micro-USD; anything else is no answer. */
export function answeredCostMicroUsd(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export const EMPTY_USAGE = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 } as const;

/** Appended to the system prompt for backends with no native JSON-schema mode. */
export function jsonSchemaInstruction(name: string, schema: object): string {
  return (
    `\n\nRespond with ONLY a single JSON object named "${name}" matching this JSON Schema — ` +
    `no prose, no markdown fences, no keys beyond the schema:\n` +
    JSON.stringify(schema)
  );
}

/** Outermost-brace JSON from a fenced/prosy reply, or null. No repair: a mangled reply must fall back. */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  const candidate = text.slice(start, end + 1);
  try {
    JSON.parse(candidate);
    return candidate;
  } catch {
    return null;
  }
}

/**
 * Strip the `{"<name>": {...}}` envelope {@link jsonSchemaInstruction}'s wording induces, unless the schema
 * requires that key (then it is the payload).
 */
export function unwrapSchemaEnvelope(json: string, name: string, schema: object): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json;

  const outer = parsed as Record<string, unknown>;
  const keys = Object.keys(outer);
  if (keys.length !== 1 || keys[0] !== name) return json;

  const inner = outer[name];
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) return json;

  const required = (schema as { required?: unknown }).required;
  if (Array.isArray(required) && required.includes(name)) return json;

  return JSON.stringify(inner);
}

/** A code, or codes joined by `:`. At most 64 word characters, `.` and `-`: never prose. */
const SAFE_CODE = /^[\w.-]+(?::[\w.-]+)*$/;
const SAFE_CODE_MAX = 64;

/**
 * A non-2xx as status plus a code-shaped enum. Never free text: a 4xx body can echo transcript or contact data
 * into logs. A code keeps its `:` parts, so `provider_not_configured:groq` is not retried as a bare 503.
 */
export function safeErrorCode(prefix: string, status: number, body: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as {
      error?: string | { code?: unknown; type?: unknown };
      code?: unknown;
      type?: unknown;
    };
    // A bare string `error` is Admin's gateway shape; vendors nest an object.
    const raw =
      typeof parsed?.error === "string"
        ? parsed.error
        : (parsed?.error?.code ?? parsed?.error?.type ?? parsed?.code ?? parsed?.type);
    if (typeof raw === "string" && raw.length <= SAFE_CODE_MAX && SAFE_CODE.test(raw)) detail = `:${raw}`;
  } catch {
    // Non-JSON body → omit entirely; it could contain echoed input.
  }
  return `${prefix}_${status}${detail}`;
}

/**
 * What went wrong, the same for every provider; branch on this, never on the vendor.
 * - `auth`: the key was refused (401, 403). Retrying will not help.
 * - `rate_limit`: 429.
 * - `overloaded`: 503, Anthropic's 529.
 * - `timeout`: the call's deadline. A caller's own abort is never this: it rethrows as it came.
 * - `refusal`: the model declined.
 * - `bad_request`: any other 4xx.
 * - `upstream`: any other 5xx.
 * - `empty_response`, `output_truncated`, `schema_parse_failed`: an unusable 2xx. Truncation is an error only in
 * schema mode; plain text reports `truncated`.
 */
export type AiErrorKind =
  | "auth"
  | "rate_limit"
  | "overloaded"
  | "timeout"
  | "refusal"
  | "bad_request"
  | "upstream"
  | "empty_response"
  | "output_truncated"
  | "schema_parse_failed";

/** `message` is a code-shaped string, never a vendor's free text, so logging it echoes nothing from a 4xx body. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** The backend's name: `anthropic`, `openai`, `google`, `openrouter`, `openai-compatible`, `admin`. */
  readonly provider: string;
  /** The HTTP status, when there was one. */
  readonly status?: number;
  /** Set when the provider answered 2xx and the contract refused the answer: it was billed either way. */
  readonly usage?: DetailedCompletion["usage"];

  constructor(provider: string, kind: AiErrorKind, message: string, status?: number, usage?: DetailedCompletion["usage"]) {
    super(message);
    this.name = "AiError";
    this.provider = provider;
    this.kind = kind;
    if (status !== undefined) this.status = status;
    if (usage !== undefined) this.usage = usage;
  }
}

/** The kind a non-2xx status means, the same for every provider. */
export function aiErrorKindForStatus(status: number): AiErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 503 || status === 529) return "overloaded";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 400 && status < 500) return "bad_request";
  return "upstream";
}

/** Retries only the kinds in `retryOn`, and always inside the call's one deadline. */
export interface AiRetryPolicy {
  /** Calls in all, the first included. 1 never retries. */
  attempts: number;
  /** The first retry waits about this long; each later one about twice the one before. */
  baseDelayMs: number;
  /** No wait is longer. A provider's `Retry-After` beyond it ends the retries rather than waiting it out. */
  maxDelayMs: number;
  retryOn: readonly AiErrorKind[];
}

/** For a provider called on the operator's own key. */
export const AI_RETRY_POLICY: AiRetryPolicy = { attempts: 3, baseDelayMs: 500, maxDelayMs: 8_000, retryOn: ["rate_limit", "overloaded"] };

/**
 * The wait before retry `retry` (0 for the first), or null to stop. A `Retry-After` is honoured when it fits under
 * `maxDelayMs`; otherwise the wait doubles with jitter, so callers that failed together do not retry together.
 */
export function aiRetryDelayMs(policy: AiRetryPolicy, retry: number, retryAfter: string | null, now = Date.now(), random = Math.random): number | null {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
    if (Number.isFinite(ms)) return ms > policy.maxDelayMs ? null : Math.max(0, ms);
  }
  const ceiling = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** retry);
  return Math.round(ceiling / 2 + random() * (ceiling / 2));
}

/** Cut short by the call's deadline or the caller: rejects with the signal's reason, like `fetch`. */
export function aiRetryWait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Bump on any payload change and keep the previous version parseable for one release; admin refuses unknown versions. */
export const AI_GATEWAY_CONTRACT_VERSION = 2;

/**
 * The version a request with `messages` or `tools` is sent as. A bump, not optional fields: an older Admin would
 * drop the tools and answer a different question; it refuses v3 instead.
 */
export const AI_GATEWAY_TOOLS_CONTRACT_VERSION = 3;

/**
 * How Admin answers a repeat of a request id on `/complete` or `/image`, never calling the vendor again.
 * - Still running: 409 `in_progress` with `Retry-After` in seconds; the backends wait and ask again with the same
 * id.
 * - Finished and kept (`keepForRepeat`): the same answer with {@link GATEWAY_REPLAY_HEADER} `1`, or the same
 * refusal.
 * - Anything else: 409 `duplicate_request`. Timeouts and outages are never kept.
 */
export const GATEWAY_IN_PROGRESS = "in_progress";
export const GATEWAY_IN_PROGRESS_RETRY_AFTER_SECONDS = 3;
export const GATEWAY_REPLAY_HEADER = "x-codefox-replay";

/** Body of admin's `POST /api/llm/complete`. Carries `tier`, never a model: products must not pick their own spend. */
export interface AdminGatewayRequest {
  /** Number, not a literal, so admin can accept two versions during a rollout. */
  v: number;
  system: string;
  user: string;
  maxTokens: number;
  tier: ModelTier;
  schema?: JsonSchemaSpec;
  temperature?: number;
  /** Admin sends it only to Anthropic models that accept it and ignores it for every other model and vendor. */
  effort?: Effort;
  /** Idempotency key for the usage row; retries resend it so nothing is billed twice. */
  requestId: string;
  /**
   * How long the caller waits, in milliseconds. Admin keeps its vendor call inside it, so it never bills a call the
   * caller has stopped waiting for.
   */
  deadlineMs?: number;
  /** Keep the final answer briefly for a repeat of `requestId`. Absent, Admin keeps nothing. */
  keepForRepeat?: boolean;
  /**
   * The product's user id, for attribution only. An unknown one is metered `unresolved` and changes nothing about
   * the completion.
   */
  externalUserId?: string;
  /** v3 only. The whole conversation; it replaces `user`, which is then "". */
  messages?: ChatMessage[];
  /** v3 only. The tools the model may call this turn; never together with `schema`. */
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /** v3 only. Ask the vendor to cache the conversation's prefix for the next turn ({@link CompletionRequest.cache}). */
  cache?: boolean;
}

/** Normalized, not an Anthropic passthrough: `usage` is the four classes the cost model prices. */
export interface AdminGatewayResponse {
  v: typeof AI_GATEWAY_CONTRACT_VERSION;
  text: string;
  provider: string;
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheWriteTokens: number;
    cacheReadTokens: number;
  };
  latencyMs: number;
  /** Hit the output ceiling (admin silently clamps `maxTokens`). Optional, so not a version bump. */
  truncated?: boolean;
  /**
   * Whether an owner marked `model` as evaluated for this app and tier. A product that answers customers unreviewed
   * withholds any answer that does not say `true`; absent is "not evaluated".
   */
  evaluated?: boolean;
  /** Answered to a request that offered `tools`: the assistant turn as blocks, ready to append to `messages`. */
  content?: ChatBlock[];
  /** Answered with `content`: why the turn ended. */
  stopReason?: StopReason;
  /** Cost in micro-USD. Absent from an older Admin and for a model it cannot price. */
  cost_micro_usd?: number;
}

/** Bump on any change to the status body or answer; admin refuses unknown versions. */
export const AI_STATUS_CONTRACT_VERSION = 1;

/**
 * What `/complete` and `/transcribe` would do for the calling app now (signed `{ v }`, no usage row).
 * - `limit`: the app's kill switch and ceilings; `limits`: the numbers (`configured: false`: the defaults apply).
 * - `tiers`: each chat tier's model, plus `image`, and whether Admin holds its vendor's key.
 * - `transcription`: every model `/transcribe` accepts.
 * - `transcribe`, `speak`: the model each audio tier routes to. An older Admin omits them, and then the request's
 * answer decides.
 */
export interface AdminGatewayStatus {
  v: typeof AI_STATUS_CONTRACT_VERSION;
  limit: { allowed: true } | { allowed: false; code: string };
  limits: {
    enabled: boolean;
    dailyCallLimit: number;
    /** Calls in the last 24 hours (every tier, transcriptions included). */
    dailyCalls: number;
    /** USD over a rolling 30 days; null is uncapped. */
    monthlySpendLimitUsd: number | null;
    monthlySpendUsd: number;
    configured: boolean;
  };
  tiers: Array<{ tier: ModelTier | ImageTier; model: string; configured: boolean }>;
  transcription: Array<{ model: string; configured: boolean }>;
  transcribe?: AdminAudioRoute;
  speak?: AdminAudioRoute;
  /**
   * The sizes the routed `image` model draws. Absent from an older Admin: then only the first three of {@link
   * IMAGE_SIZES} are safe to ask.
   */
  imageSizes?: ImageSize[];
}

/** What an audio tier (`transcribe`, `speak`) routes to for the calling app. */
export interface AdminAudioRoute {
  model: string;
  /** Whether admin holds the key for that model's vendor. */
  configured: boolean;
}

/** Its own tier, not a `ModelTier`, so no chat caller ever lands on it. */
export type TranscribeTier = "transcribe";

/**
 * Bump on any change to the metadata or response; Admin refuses unknown versions, v1 (which named a model)
 * included.
 */
export const AI_TRANSCRIBE_CONTRACT_VERSION = 2;

/**
 * The metadata travels as JSON in this header; the body is the audio itself. Build it with {@link
 * transcribeMetaJson}: a header carries no character past 0xFF.
 */
export const TRANSCRIBE_META_HEADER = "x-codefox-transcribe";

/** Most audio one transcribe request may carry, in bytes (Groq's per-file limit is 25 MB; admin refuses past this). */
export const TRANSCRIBE_MAX_AUDIO_BYTES = 25_000_000;

/** Carries no model: Admin's routing chooses, so a product cannot pick its own spend. */
export interface AdminTranscribeRequest {
  v: number;
  /** ISO 639-1. Absent, the model detects it. */
  language?: string;
  temperature?: number;
  /**
   * Names the audio is likely to contain, so they are spelled as written. Cut to {@link capVocabulary}'s limits; a
   * vendor with no such field never sees them.
   */
  vocabulary?: string[];
  /** Idempotency key for the usage row, one per piece of audio. */
  requestId: string;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and an older admin ignores it. */
  externalUserId?: string;
}

/**
 * Whisper reads at most 224 tokens of prompt; 400 characters stays under that, and keeps the header under 4 KB
 * even fully escaped.
 */
export const TRANSCRIBE_VOCABULARY_MAX_TERMS = 40;
export const TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS = 40;
export const TRANSCRIBE_VOCABULARY_MAX_CHARS = 400;

/**
 * A term too long is dropped rather than cut: half a name misleads. Terms keep their order. Admin applies this to
 * what arrives; a product applies it before sending.
 */
export function capVocabulary(terms: readonly unknown[]): string[] {
  const kept: string[] = [];
  const seen = new Set<string>();
  let length = 0;
  for (const raw of terms) {
    if (typeof raw !== "string") continue;
    const term = raw.replace(/\s+/g, " ").trim();
    if (!term || term.length > TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS || seen.has(term.toLowerCase())) continue;
    const next = length + (kept.length ? 2 : 0) + term.length;
    if (kept.length >= TRANSCRIBE_VOCABULARY_MAX_TERMS || next > TRANSCRIBE_VOCABULARY_MAX_CHARS) break;
    kept.push(term);
    seen.add(term.toLowerCase());
    length = next;
  }
  return kept;
}

/**
 * JSON with every character past ASCII escaped, so a name like "Łukasz" neither breaks `fetch` nor reads
 * differently on the two sides of the signature.
 */
export function transcribeMetaJson(meta: AdminTranscribeRequest): string {
  return JSON.stringify(meta).replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Whisper's verbose segment, as the vendor sent it, cut to what a transcript needs. Times in seconds from the file's start. */
export interface AdminTranscribeSegment {
  start: number;
  end: number;
  text: string;
  avg_logprob?: number;
  no_speech_prob?: number;
}

export interface AdminTranscribeResponse {
  /** The request's own version: a v1 caller is answered as v1. */
  v: number;
  /** The model that heard it — the one admin routed to (v2), or the one named (v1). */
  model: string;
  provider: string;
  language: string | null;
  /** Seconds of audio the vendor heard (and billed); null when it did not say. */
  duration: number | null;
  segments: AdminTranscribeSegment[];
  latencyMs: number;
}

/**
 * Signs the metadata header verbatim and the audio's SHA-256 in hex, so neither can be swapped under a captured
 * signature.
 */
export function transcribeSignedBody(metaJson: string, audioSha256Hex: string): string {
  return `${metaJson}.${audioSha256Hex}`;
}

/** Its own tier: text in, audio out, metered by characters. */
export type SpeakTier = "speak";

/**
 * Bump on any change to the request or response headers; Admin refuses unknown versions. `/speak/status` answers
 * v1 and v2 with the same shape.
 */
export const AI_SPEAK_CONTRACT_VERSION = 2;

/**
 * Groq's own per-request ceiling for Orpheus. A caller with a longer prompt cuts it at sentence ends and joins the
 * audio.
 */
export const SPEAK_MAX_CHARS = 200;

/**
 * Names a `voice`, never a model; the voice must be one `/speak/status` lists. The answer is `audio/wav`, not
 * JSON, with {@link AdminSpeakResponseMeta} in `x-codefox-speak`.
 */
export interface AdminSpeakRequest {
  v: number;
  voice: string;
  /** At most {@link SPEAK_MAX_CHARS} characters. */
  input: string;
  /** Idempotency key for the usage row, one per piece of text. */
  requestId: string;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and an older admin ignores it. */
  externalUserId?: string;
}

/** The answer's response header: the audio's metadata, while the body is the WAV itself. */
export const SPEAK_META_HEADER = "x-codefox-speak";

export interface AdminSpeakResponseMeta {
  /** The request's own version. */
  v: number;
  /** The model that spoke. */
  model: string;
  voice: string;
  provider: string;
  /** Characters billed — the input's length. */
  characters: number;
  latencyMs: number;
}

/** One of a speech model's voices, as admin names it: the vendor's id, and words a person picks it by. */
export interface AdminSpeakVoice {
  id: string;
  label: string;
}

/**
 * Whether `/speak` would serve the calling app now. `configured: false`: Admin holds no key for any speech model.
 * `limit` includes `speech_budget_reserved`: speech never uses the last 20% of the app's daily calls.
 * `route` is what a v2 caller reads, with the only voices `/speak` accepts from this app; `models` stays for v1
 * callers.
 */
export interface AdminSpeakStatus {
  v: number;
  configured: boolean;
  limit: { allowed: true } | { allowed: false; code: string };
  models: Array<{ model: string; voices: string[] }>;
  route?: AdminAudioRoute & { voices: AdminSpeakVoice[] };
}

/** Its own tier: text in, vectors out, billed per input token. */
export type EmbedTier = "embed";

/** Bump on any change to the embed request or response; admin refuses unknown versions. */
export const AI_EMBED_CONTRACT_VERSION = 1;

/** Most texts one embed request carries, and the most characters any one of them may hold. */
export const EMBED_MAX_INPUTS = 64;
export const EMBED_MAX_INPUT_CHARS = 8_000;

/**
 * Voyage and Cohere embed a text to be searched and a search differently. OpenAI-shaped APIs refuse the field, so
 * it is not sent there.
 */
export type EmbedInputType = "document" | "query";

/**
 * No model: the answer names it, so a product knows when its stored vectors came from another. `dimensions` is the
 * length the product stores; a shorter answer is padded with zeros, which keeps cosine distance.
 */
export interface AdminEmbedRequest {
  v: number;
  input: string[];
  inputType: EmbedInputType;
  dimensions?: number;
  /** Idempotency key for the usage row, one per request. */
  requestId: string;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and an older admin ignores it. */
  externalUserId?: string;
}

export interface AdminEmbedResponse {
  v: number;
  /** One per input, in the input's order. */
  vectors: number[][];
  model: string;
  provider: string;
  usage: { inputTokens: number };
  latencyMs: number;
}

/** Its own tier: a prompt in, one picture out, billed per picture by its size. */
export type ImageTier = "image";

/** Bump on any change to the image request or response; admin refuses unknown versions. */
export const AI_IMAGE_CONTRACT_VERSION = 1;

/** The most characters one image prompt may hold. */
export const IMAGE_MAX_PROMPT_CHARS = 2_000;

/**
 * A new size must keep the current models' rule: both edges multiples of 16, a ratio within 1:3 to 3:1, 655,360 to
 * 8,294,400 pixels. Not every model serves every size: see {@link AdminGatewayStatus.imageSizes}; `/image` refuses
 * another with 400 `size_not_offered`.
 */
export type ImageSize = "1536x1024" | "1024x1024" | "1024x1536" | "1024x1280" | "1536x800" | "1536x864";
export const IMAGE_SIZES = ["1536x1024", "1024x1024", "1024x1536", "1024x1280", "1536x800", "1536x864"] as const satisfies readonly ImageSize[];

/** No model: Admin routes to one, and the answer says which. */
export interface AdminImageRequest {
  v: number;
  /** At most {@link IMAGE_MAX_PROMPT_CHARS} characters. */
  prompt: string;
  size: ImageSize;
  /** Idempotency key for the usage row, one per picture, and answered again for a repeat as on {@link AdminGatewayRequest}. */
  requestId: string;
  /** The caller's own patience, as on {@link AdminGatewayRequest.deadlineMs}. */
  deadlineMs?: number;
  /** Keep the picture briefly for a repeat of the same id, as on {@link AdminGatewayRequest.keepForRepeat}. */
  keepForRepeat?: boolean;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and never sent to the vendor. */
  externalUserId?: string;
}

export interface AdminImageResponse {
  v: number;
  /** The picture, a PNG, as base64. */
  image_base64: string;
  mime: "image/png";
  model: string;
  provider: string;
  latencyMs: number;
  /** What the picture cost in micro-USD, from Admin's price table; absent for a model Admin cannot price. */
  cost_micro_usd?: number;
}

/** Keep head and tail with a marker: a transcript's decisions land in the wrap-up. */
export function clampForModel(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const marker = "\n\n…[truncated — middle omitted]…\n\n";
  if (budget <= marker.length) return text.slice(0, budget);
  const head = Math.floor((budget - marker.length) * 0.45);
  const tail = budget - marker.length - head;
  return text.slice(0, head) + marker + text.slice(-tail);
}
