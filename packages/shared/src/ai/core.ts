/**
 * Pure helpers for the LLM seam — no network, env or `server-only`, so it is
 * importable from Next, plain Node workers and tests.
 */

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
 * One piece of a turn in a tool-use conversation. An assistant turn is text and `tool_use` blocks; the user's reply to
 * it carries one `tool_result` per call, matched by id. This is the Messages shape because the other dialects (OpenAI's
 * `tool_calls` and `role: "tool"`) map onto it without loss, and each backend does that mapping.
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
  /**
   * The whole conversation so far, for a tool-use loop: the caller owns the history and sends it back each turn.
   * When present it replaces `user`. Tool use is served by every backend, Admin's gateway included (contract v3,
   * {@link AI_GATEWAY_TOOLS_CONTRACT_VERSION}).
   */
  messages?: ChatMessage[];
  /** Tools the model may call this turn. The answer then carries {@link DetailedCompletion.toolCalls}. */
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  /**
   * Ask the provider to cache this request's prefix (system, tools, and the conversation up to its last block) for the
   * next turn of a growing conversation. Anthropic's dialects send `cache_control` breakpoints; a dialect that caches
   * on its own (OpenAI's) ignores it.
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
  /**
   * The calling product's own user id the request is made for. Only admin's gateway reads it, to put the usage row on
   * that person's org (`app_identities`); a vendor backend never sends it anywhere.
   */
  externalUserId?: string;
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
   * Set when the request carried `tools`: the assistant turn as blocks (text and `tool_use`), ready to append to
   * `messages`, and why it ended. `text` is the turn's text, and is allowed to be empty on a turn that only calls tools.
   */
  content?: ChatBlock[];
  stopReason?: StopReason;
  /**
   * Admin's gateway only: whether an owner has marked the model that answered as evaluated for this app and tier
   * ({@link AdminGatewayResponse.evaluated}). Absent from any other backend, and from an Admin that predates it — which
   * a product that withholds on it must read as "not evaluated".
   */
  evaluated?: boolean;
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
 * Strip the `{"<name>": {...}}` envelope {@link jsonSchemaInstruction}'s wording
 * induces. Refused when the schema requires that key at top level (then it is the
 * payload). Returns the input untouched on anything unexpected.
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

/**
 * What {@link safeErrorCode} lets through after the status: a code, or codes joined by `:` — admin's
 * `provider_not_configured:<vendor>` is one. Word characters, `.` and `-` only, at most 64 characters: never prose.
 */
const SAFE_CODE = /^[\w.-]+(?::[\w.-]+)*$/;
const SAFE_CODE_MAX = 64;

/**
 * Privacy-safe error for a non-2xx response: status plus a code-shaped enum only.
 * Never free text — a 4xx body can echo transcript or contact data into logs.
 *
 * A code may carry its own `:` parts (`admin_503:provider_not_configured:groq` — Admin holds no key for the vendor the
 * tier routes to). Earlier such a code was dropped whole, so that refusal arrived as a bare `admin_503` and
 * products retried what only an operator can fix.
 */
export function safeErrorCode(prefix: string, status: number, body: string): string {
  let detail = "";
  try {
    const parsed = JSON.parse(body) as {
      error?: string | { code?: unknown; type?: unknown };
      code?: unknown;
      type?: unknown;
    };
    // A bare string `error` is admin's gateway refusal shape (`{"error":"app_disabled"}`);
    // vendors nest an object. Same code-shape test either way.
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
 * What went wrong with a model call, in the suite's words rather than a vendor's. Every shared backend throws an
 * {@link AiError} with one of these for the same situation, whichever provider is behind it, so a caller branches on
 * `kind` (or keeps reading the code in `message`) and never learns which vendor answered.
 *
 *  - `auth`: the key was refused (401, 403). An operator's fix; retrying will not help.
 *  - `rate_limit`: too many calls or too little quota (429).
 *  - `overloaded`: the provider is busy (503, Anthropic's 529).
 *  - `timeout`: no answer inside the call's deadline. A caller's own abort is never this: it rethrows as it came.
 *  - `refusal`: the model declined (Anthropic's `refusal`, OpenAI's `refusal` or `content_filter`).
 *  - `bad_request`: any other 4xx, such as a model id the provider does not know.
 *  - `upstream`: any other 5xx.
 *  - `empty_response`, `output_truncated`, `schema_parse_failed`: a 2xx that is no use. Truncation is an error only
 *    in schema mode, where the lost tail is the closing brace; a plain text answer reports `truncated` instead.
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

/**
 * A model call's failure. `message` is the same code-shaped string the backends always threw
 * (`anthropic_429:rate_limit_error`, `openai_refusal`, `admin_output_truncated`), never a vendor's free text, so a
 * product that logs `message` keeps logging nothing a 4xx body could have echoed.
 */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** The backend's name: `anthropic`, `openai`, `google`, `openrouter`, `openai-compatible`, `admin`. */
  readonly provider: string;
  /** The HTTP status, when there was one. */
  readonly status?: number;
  /**
   * What the call cost, when the provider answered 2xx and the contract refused the answer (`refusal`, `empty_response`,
   * `output_truncated`, `schema_parse_failed`): it was billed either way. Absent for a non-2xx, which reports none.
   */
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

/**
 * When a backend tries a call again, the same for every provider: only for the kinds in `retryOn` (a busy provider,
 * never a refused key or a bad request), at most `attempts` calls in all, and always inside the call's one deadline,
 * so a retry never makes a caller wait longer than it asked to.
 */
export interface AiRetryPolicy {
  /** Calls in all, the first included. 1 never retries. */
  attempts: number;
  /** The first retry waits about this long; each later one about twice the one before. */
  baseDelayMs: number;
  /** No wait is longer. A provider's `Retry-After` beyond it ends the retries rather than waiting it out. */
  maxDelayMs: number;
  retryOn: readonly AiErrorKind[];
}

/** The suite's policy for a provider called on the operator's own key: two retries for a rate limit or an overload. */
export const AI_RETRY_POLICY: AiRetryPolicy = { attempts: 3, baseDelayMs: 500, maxDelayMs: 8_000, retryOn: ["rate_limit", "overloaded"] };

/**
 * How long to wait before retry number `retry` (0 for the first), or null to stop. A provider's `Retry-After`
 * (seconds, or an HTTP date) is honoured when it fits under `maxDelayMs`; otherwise the wait doubles from
 * `baseDelayMs` with jitter (half fixed, half random), so callers that failed together do not retry together.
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

/** Bump on any payload change and keep the previous version parseable for one release; admin refuses unknown versions. */
export const AI_GATEWAY_CONTRACT_VERSION = 2;

/**
 * The version a tool-use turn is sent as (a request with `messages` or `tools`). A plain completion still goes as
 * {@link AI_GATEWAY_CONTRACT_VERSION}, so nothing an existing caller sends changes. It is a bump rather than optional
 * fields because an Admin that predates it would drop the tools it does not know and answer a different question; a
 * v3 body is refused by such an Admin (`contract_version_mismatch`) instead.
 */
export const AI_GATEWAY_TOOLS_CONTRACT_VERSION = 3;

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
  /** Idempotency key for the usage row; retries resend it to avoid double-billing. */
  requestId: string;
  /**
   * The calling product's user id, for attribution only: admin resolves it through `app_identities` to an org and
   * meters the call there, or leaves the row `unresolved`. Optional and additive, so not a version bump — an admin
   * that predates it drops the unknown key and meters `unresolved`, exactly as before; nothing about the completion
   * changes either way.
   */
  externalUserId?: string;
  /**
   * v3 only. The whole conversation of a tool-use loop, in the suite's one block shape ({@link ChatBlock}); it replaces
   * `user`, which is then "". The caller owns the history and sends it back each turn.
   */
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
   * Whether an owner has marked `model` as evaluated for this app and tier in Admin → Usage (`llm_evaluated_models`).
   * A product whose tier answers its customers unreviewed (Culpeo's visitor replies) withholds any answer that does not
   * say `true`. Optional, so not a version bump: an Admin that predates it sends none, and that is "not evaluated".
   */
  evaluated?: boolean;
  /** Answered to a request that offered `tools`: the assistant turn as blocks, ready to append to `messages`. */
  content?: ChatBlock[];
  /** Answered with `content`: why the turn ended. */
  stopReason?: StopReason;
}

/** Bump on any change to the status body or answer; admin refuses unknown versions. */
export const AI_STATUS_CONTRACT_VERSION = 1;

/**
 * Admin's `POST /api/llm/status` (signed `{ v }`, no usage row): what `/complete` and `/transcribe` would do for the
 * calling app right now, so a product's admin screen can say why AI would not run before anything is sent.
 *
 *  - `limit` is the app's kill switch and ceilings as both routes apply them; `limits` the numbers behind it (an owner
 *    edits them in admin's Usage screen — `configured: false` means nobody has, and the defaults apply).
 *  - `tiers` is each chat tier as `/complete` routes it for this app, and whether admin holds the key for that
 *    model's vendor.
 *  - `transcription` is every model `/transcribe` accepts, and whether admin holds its vendor's key.
 *  - `transcribe` and `speak` are the model each audio tier routes to for this app, and whether
 *    admin holds that model's vendor key. Optional and additive, so not a version bump: an admin from before audio
 *    routing omits them, and a product then knows nothing about them (the request's answer decides).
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
  tiers: Array<{ tier: ModelTier; model: string; configured: boolean }>;
  transcription: Array<{ model: string; configured: boolean }>;
  transcribe?: AdminAudioRoute;
  speak?: AdminAudioRoute;
}

/** What an audio tier (`transcribe`, `speak`) routes to for the calling app, as admin's status routes say it. */
export interface AdminAudioRoute {
  model: string;
  /** Whether admin holds the key for that model's vendor. */
  configured: boolean;
}

/**
 * Its own tier, deliberately NOT a fourth `ModelTier`: a classifier answers
 * questions with probabilities, it does not write text, so no `completeText`
 * caller may ever land on it (and no exhaustive `ModelTier` switch has to learn it).
 */
export type ClassifyTier = "decide";

/** One question for the classifier. `noul` = a 0..1 yes-likelihood, `choice` = pick one option, `score` = pick a level. */
export type ClassifyQuestion =
  | { type: "noul"; instructions: string | object; criteria?: { true?: string; false?: string } }
  | { type: "choice"; instructions: string | object; criteria: Record<string, string | object | null> }
  | { type: "score"; instructions: string | object; criteria: Array<string | object> };

export type ClassifyAnswer =
  | { type: "noul"; noul: number }
  | { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
  | { type: "score"; score: number; probabilities: Record<string, number>; confidence: number };

export interface ClassifyRequest {
  /** What is being judged — a transcript window, a record. Sent verbatim; never logged. */
  state: unknown;
  questions: Record<string, ClassifyQuestion>;
  tier: "decide";
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The calling product's user id the request is made for, as on {@link CompletionRequest}: attribution only. */
  externalUserId?: string;
}

export interface ClassifyResult {
  /** Exactly the requested ids, each of its question's type — validated by the backend. */
  answers: Record<string, ClassifyAnswer>;
  model: string;
  provider: string;
  latencyMs: number;
  usage: { inputTokens: number };
}

/** Bump on any change to the classify wire body; admin refuses unknown versions. */
export const AI_CLASSIFY_CONTRACT_VERSION = 1;

/** Body of admin's `POST /api/llm/classify`. `tier`, never a model — same rule as completions. */
export interface AdminClassifyRequest {
  v: number;
  state: unknown;
  questions: Record<string, ClassifyQuestion>;
  tier: ClassifyTier;
  requestId: string;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and an older admin ignores it. */
  externalUserId?: string;
}

export interface AdminClassifyResponse {
  answers: Record<string, ClassifyAnswer>;
  model: string;
  provider: string;
  latencyMs: number;
  usage: { inputTokens: number; outputTokens: number };
}

/**
 * Its own tier, like `decide`: audio in, timed segments out — no chat or classify caller ever lands on it. Routed per
 * app like a chat tier (admin's `llm_routing_policy`, `(app, 'transcribe')`), but only ever to a transcription model.
 */
export type TranscribeTier = "transcribe";

/**
 * Bump on any change to the transcribe metadata or response; admin refuses unknown versions.
 *
 * v2: the request names no model — admin routes `(app, transcribe)` to one and the answer says which —
 * and may carry a {@link AdminTranscribeRequest.vocabulary} hint. Admin keeps accepting v1 (a named model,
 * {@link AdminTranscribeRequestV1}) for one release, so it can deploy before its callers.
 */
export const AI_TRANSCRIBE_CONTRACT_VERSION = 2;

/**
 * The request's metadata travels as JSON in this header; the body is the audio itself (one WAV), so a 24 MB piece is
 * never base64'd into a JSON body. Build it with {@link transcribeMetaJson}: a header carries no character past 0xFF.
 */
export const TRANSCRIBE_META_HEADER = "x-codefox-transcribe";

/** Most audio one transcribe request may carry, in bytes (Groq's per-file limit is 25 MB; admin refuses past this). */
export const TRANSCRIBE_MAX_AUDIO_BYTES = 25_000_000;

/**
 * Metadata of admin's `POST /api/llm/transcribe`. Carries no model, like completions: admin's routing for
 * `(app, transcribe)` chooses one from the transcription models it prices, so a product cannot pick its own spend.
 */
export interface AdminTranscribeRequest {
  v: number;
  /** ISO 639-1. Absent, the model detects it. */
  language?: string;
  temperature?: number;
  /**
   * Words and names the audio is likely to contain — a product's own name, its clients' — so the model spells them as
   * written rather than as heard ("Codefox", not "Kodafox"). Admin hands them to the vendor where it can (Whisper: its
   * `prompt`), cut to {@link capVocabulary}'s limits; a vendor with no such field never sees them.
   */
  vocabulary?: string[];
  /** Idempotency key for the usage row, one per piece of audio. */
  requestId: string;
  /** Attribution only, as on {@link AdminGatewayRequest}: optional, and an older admin ignores it. */
  externalUserId?: string;
}

/**
 * The v1 shape, still accepted by admin for one release: it names the model the product pinned,
 * allowlisted by admin's pricing. New callers send {@link AdminTranscribeRequest}.
 */
export interface AdminTranscribeRequestV1 extends Omit<AdminTranscribeRequest, "vocabulary"> {
  model: string;
}

/**
 * The vocabulary hint's limits. Whisper reads at most 224 tokens of prompt; 400 characters stays under that even for
 * names that cost two characters a token, and keeps the metadata header (4 KB) clear even when every character has
 * to be escaped.
 */
export const TRANSCRIBE_VOCABULARY_MAX_TERMS = 40;
export const TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS = 40;
export const TRANSCRIBE_VOCABULARY_MAX_CHARS = 400;

/**
 * A vocabulary cut to its limits: each term trimmed with its spaces collapsed, blanks and repeats (in any case) dropped,
 * a term longer than {@link TRANSCRIBE_VOCABULARY_MAX_TERM_CHARS} dropped rather than cut (half a name misleads), and
 * terms kept in order while they fit {@link TRANSCRIBE_VOCABULARY_MAX_TERMS} and, joined by ", ",
 * {@link TRANSCRIBE_VOCABULARY_MAX_CHARS}. Admin applies it to what arrives; a product applies it before sending.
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
 * The transcribe metadata as the header carries it: JSON with every character past ASCII escaped (`é`), so a
 * name like "Łukasz" in the vocabulary neither breaks `fetch` (a header holds no character past 0xFF) nor reads
 * differently on the two sides of the signature. Still plain JSON: `JSON.parse` reads it back unchanged.
 */
export function transcribeMetaJson(meta: AdminTranscribeRequest | AdminTranscribeRequestV1): string {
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
 * The "body" a transcription signs (inside `signedGatewayPayload`): the metadata header verbatim and the audio's
 * SHA-256 in hex. Covering both means neither can be swapped under a captured signature — a different piece of audio,
 * or the same audio under different metadata (another vocabulary, or a v1 caller's model), fails `bad_signature`.
 */
export function transcribeSignedBody(metaJson: string, audioSha256Hex: string): string {
  return `${metaJson}.${audioSha256Hex}`;
}

/**
 * Its own tier, like `transcribe`: text in, audio out — metered by characters, and routed per app
 * (`(app, 'speak')` in admin's `llm_routing_policy`) only ever to a speech model.
 */
export type SpeakTier = "speak";

/**
 * Bump on any change to the speak request or response headers; admin refuses unknown versions.
 *
 * v2: the request names no model — admin routes `(app, speak)` to one, and the answer's
 * {@link SPEAK_META_HEADER} says which. Admin keeps accepting v1 (a named model, {@link AdminSpeakRequestV1}) for one
 * release. `/speak/status` answers both versions with the same additive shape.
 */
export const AI_SPEAK_CONTRACT_VERSION = 2;

/**
 * Groq's own per-request ceiling for Orpheus ("Keep input text under 200 characters maximum per request",
 * console.groq.com/docs/model/canopylabs/orpheus-v1-english, read). Admin refuses longer input rather than
 * forward a request the vendor refuses; a caller with a longer prompt cuts it at sentence ends and joins the audio.
 */
export const SPEAK_MAX_CHARS = 200;

/**
 * Body of admin's `POST /api/llm/speak` (plain signed JSON, like `/complete`). It names a `voice` and never a model:
 * admin's routing for `(app, speak)` chooses the model, and the voice must be one of that model's (admin's
 * `/speak/status` lists them). The answer is the audio itself (`audio/wav`), not JSON, with `x-codefox-speak` carrying
 * {@link AdminSpeakResponseMeta} — including the model that spoke.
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

/** The v1 shape, still accepted by admin for one release: it names its model. */
export interface AdminSpeakRequestV1 extends AdminSpeakRequest {
  model: string;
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
 * Admin's `POST /api/llm/speak/status` (signed `{ v }`, no usage row): whether `/speak` would serve the calling app
 * now. `configured: false` means Admin holds no key for any speech model (its `GROQ_API_KEY` is unset); `limit` is the
 * app's own kill switch and ceilings, as `/speak` would apply them — including `speech_budget_reserved`, the last
 * 20% of the app's daily calls, which speech never uses.
 *
 * `route` is what a v2 caller reads: the model this app's `speak` tier routes to, whether admin
 * holds its vendor's key, and its voices — the only voices `/speak` accepts from this app. Optional and additive: an
 * admin from before speech routing omits it, and a v1 caller ignores it. `models` stays for v1 callers.
 */
export interface AdminSpeakStatus {
  v: number;
  configured: boolean;
  limit: { allowed: true } | { allowed: false; code: string };
  models: Array<{ model: string; voices: string[] }>;
  route?: AdminAudioRoute & { voices: AdminSpeakVoice[] };
}

/**
 * Its own tier, like `transcribe`: text in, vectors out, billed per input token, and routed per app (`(app, 'embed')`
 * in admin's `llm_routing_policy`) only ever to an embedding model. A product never names the model, as with chat.
 */
export type EmbedTier = "embed";

/** Bump on any change to the embed request or response; admin refuses unknown versions. */
export const AI_EMBED_CONTRACT_VERSION = 1;

/** Most texts one embed request carries, and the most characters any one of them may hold. */
export const EMBED_MAX_INPUTS = 64;
export const EMBED_MAX_INPUT_CHARS = 8_000;

/**
 * Whether the texts are what will be searched (`document`) or a search (`query`). Voyage and Cohere embed the two
 * differently and search better for knowing; OpenAI-shaped APIs take no such field and the hint is not sent there.
 */
export type EmbedInputType = "document" | "query";

/**
 * Body of admin's `POST /api/llm/embed` (plain signed JSON, like `/complete`). No model: admin routes `(app, embed)`
 * to one, and the answer says which, so a product knows when its stored vectors came from another model.
 * `dimensions` is the length the product stores; admin asks a model that can shorten its vectors for that length,
 * and answers whatever length the model gave (a product pads a shorter vector with zeros, which keeps cosine distance).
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

/** Keep head and tail with a marker: a transcript's decisions land in the wrap-up. */
export function clampForModel(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const marker = "\n\n…[truncated — middle omitted]…\n\n";
  if (budget <= marker.length) return text.slice(0, budget);
  const head = Math.floor((budget - marker.length) * 0.45);
  const tail = budget - marker.length - head;
  return text.slice(0, head) + marker + text.slice(-tail);
}
