/**
 * Every backend keeps one contract: one PNG per request, checked by its signature; failures as the same {@link
 * AiError} kinds as chat, never carrying the key or a vendor's words.
 * Keep this dependency-free: a worker and Next import it alike.
 */

import { adminGatewayHeaders, postJson } from "./backend.ts";
import {
  AI_IMAGE_CONTRACT_VERSION,
  AiError,
  IMAGE_MAX_PROMPT_CHARS,
  IMAGE_SIZES,
  answeredCostMicroUsd,
  type AdminImageRequest,
  type AdminImageResponse,
  type AiRetryPolicy,
  type ImageSize,
} from "./core.ts";
import type { AiProviderId } from "./providers.ts";

export { AI_IMAGE_CONTRACT_VERSION, type ImageSize } from "./core.ts";

export const ADMIN_IMAGE_PATH = "/api/llm/image";

export interface ImageRequest {
  /** What to draw, at most {@link IMAGE_MAX_PROMPT_CHARS} characters. */
  prompt: string;
  size: ImageSize;
  /** Attribution for Admin's meter; never sent to a vendor. */
  externalUserId?: string;
  /**
   * Admin's gateway only: the caller's own id for this picture. Give it again when asking for the same picture, so
   * Admin does not draw and bill twice. Absent, one is made per call. Never sent to a vendor.
   */
  requestId?: string;
  /**
   * Admin's gateway only, with the caller's own {@link requestId}: keep the picture briefly for a repeat. Absent,
   * Admin keeps nothing.
   */
  keepForRepeat?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface GeneratedImage {
  /** The picture's bytes, a PNG. */
  bytes: Uint8Array;
  mime: "image/png";
  /** The model that answered: the one named, or the one Admin routed to. */
  model: string;
  provider: string;
  latencyMs: number;
  /** What it cost in micro-USD, when Admin priced it. Absent from a vendor backend, and for a model Admin cannot price. */
  costMicroUsd?: number;
  /**
   * The vendor's own count of what it billed; Admin prices a model sold by the token from it. Absent from the
   * gateway.
   */
  usage?: ImageUsage;
}

/** What a picture billed, in tokens, as the vendor counted them. */
export interface ImageUsage {
  inputTextTokens: number;
  inputImageTokens: number;
  outputTokens: number;
}

export interface ImageBackend {
  readonly name: string;
  generate(request: ImageRequest): Promise<GeneratedImage>;
}

type FetchLike = typeof fetch;

/**
 * Tens of seconds is normal for a picture. Admin's `/api/llm/image` also holds this under the caller's
 * `deadlineMs`.
 */
export const IMAGE_VENDOR_TIMEOUT_MS = 120_000;
/** The gateway waits for the vendor's whole deadline, so the product waits a little longer than that. */
const DEFAULT_GATEWAY_TIMEOUT_MS = 150_000;

const root = (baseUrl: string) => baseUrl.replace(/\/+$/, "");

/** The PNG signature. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** Nothing worth a call: an empty prompt, one past the ceiling, or a size nobody serves. Refused before anything is sent. */
function refuseBadRequest(name: string, request: ImageRequest): void {
  if (!request.prompt.trim()) throw new AiError(name, "bad_request", `${name}_no_prompt`);
  if (request.prompt.length > IMAGE_MAX_PROMPT_CHARS) throw new AiError(name, "bad_request", `${name}_prompt_too_long`);
  if (!(IMAGE_SIZES as readonly string[]).includes(request.size)) throw new AiError(name, "bad_request", `${name}_bad_size`);
}

/** Anything that is not base64 of a PNG is the provider's fault, refused rather than handed on. */
function decodePng(name: string, base64: unknown): Uint8Array {
  const bytes = typeof base64 === "string" && base64 ? fromBase64(base64) : null;
  if (!bytes || bytes.length <= PNG_SIGNATURE.length || !PNG_SIGNATURE.every((b, i) => bytes[i] === b)) {
    throw new AiError(name, "upstream", `${name}_bad_image`);
  }
  return bytes;
}

/** Base64 to bytes with no `Buffer` (this module also runs outside Node), or null when it is not base64. */
function fromBase64(base64: string): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

export interface OpenAiImageBackendOptions {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  retry?: AiRetryPolicy;
}

/** OpenAI's `/images/generations`: one picture, answered as `data[0].b64_json`. */
export function openAiImageBackend(options: OpenAiImageBackendOptions): ImageBackend {
  const { apiKey, model, baseUrl, timeoutMs = IMAGE_VENDOR_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  const name = "openai";
  return {
    name,
    async generate(request) {
      refuseBadRequest(name, request);
      // `quality` is pinned: Admin's pricing.ts prices medium, and gpt-image's default (`auto`) may choose high at
      // several times the price, which the meter would undercount.
      const body = { model, prompt: request.prompt, size: request.size, n: 1, quality: "medium" };
      const headers = { "content-type": "application/json", authorization: `Bearer ${apiKey}` };
      const { payload, latencyMs } = await postJson(name, fetchImpl, `${root(baseUrl)}/images/generations`, headers, JSON.stringify(body), request, timeoutMs, retry);
      const p = (payload ?? {}) as {
        data?: Array<{ b64_json?: unknown }>;
        usage?: { input_tokens?: unknown; output_tokens?: unknown; input_tokens_details?: { text_tokens?: unknown; image_tokens?: unknown } };
      };
      const bytes = decodePng(name, Array.isArray(p.data) ? p.data[0]?.b64_json : undefined);
      // OpenAI's answer does not name the model. An input with no split is the prompt's text.
      const u = p.usage;
      const usage: ImageUsage | undefined =
        u && typeof u === "object"
          ? {
              inputTextTokens: u.input_tokens_details ? count(u.input_tokens_details.text_tokens) : count(u.input_tokens),
              inputImageTokens: u.input_tokens_details ? count(u.input_tokens_details.image_tokens) : 0,
              outputTokens: count(u.output_tokens),
            }
          : undefined;
      return { bytes, mime: "image/png", model, provider: name, latencyMs, ...(usage ? { usage } : {}) };
    },
  };
}

export interface AdminGatewayImageBackendOptions {
  baseUrl: string;
  /** App id as admin's `feedSecretFor()` recognizes it. */
  app: string;
  /** Returns `X-Codefox-Signature` for the path and body, from `signedGatewayPayload`, as embed's gateway backend. */
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /** Off unless given, as for chat: Admin's own limits answer 429s a retry cannot mend. */
  retry?: AiRetryPolicy;
}

/** The request id is the same on every retry and every ask after a 409 `in_progress`. */
export function adminGatewayImageBackend(options: AdminGatewayImageBackendOptions): ImageBackend {
  const { baseUrl, app, signRequest, timeoutMs = DEFAULT_GATEWAY_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  const name = "admin";
  return {
    name,
    async generate(request) {
      refuseBadRequest(name, request);
      const body: AdminImageRequest = {
        v: AI_IMAGE_CONTRACT_VERSION,
        prompt: request.prompt,
        size: request.size,
        requestId: request.requestId ?? crypto.randomUUID(),
        deadlineMs: request.timeoutMs ?? timeoutMs,
        ...(request.keepForRepeat && request.requestId ? { keepForRepeat: true } : {}),
        ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}),
      };
      const rawBody = JSON.stringify(body);
      const headers = adminGatewayHeaders(app, ADMIN_IMAGE_PATH, rawBody, signRequest);
      const { payload } = await postJson(name, fetchImpl, `${root(baseUrl)}${ADMIN_IMAGE_PATH}`, headers, rawBody, request, timeoutMs, retry, true);
      const p = (payload ?? {}) as Partial<AdminImageResponse>;
      const cost = answeredCostMicroUsd(p.cost_micro_usd);
      return {
        bytes: decodePng(name, p.image_base64),
        mime: "image/png",
        model: typeof p.model === "string" ? p.model : "",
        provider: typeof p.provider === "string" ? p.provider : name,
        latencyMs: count(p.latencyMs),
        // Passed on only when Admin said it: an absent cost stays absent, never zero.
        ...(cost !== undefined ? { costMicroUsd: cost } : {}),
      };
    },
  };
}

/** Throws for a provider that lists no `image`. */
export function imageBackendFor(
  provider: AiProviderId,
  opts: { apiKey: string; model: string; baseUrl: string; timeoutMs?: number; fetchImpl?: FetchLike; retry?: AiRetryPolicy },
): ImageBackend {
  switch (provider) {
    case "openai":
      return openAiImageBackend(opts);
    default:
      throw new Error(`${provider} does not make images`);
  }
}
