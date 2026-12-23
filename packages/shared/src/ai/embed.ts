/**
 * Every backend keeps one contract: one vector per input, in the input's order, all the same length and finite;
 * failures as the same {@link AiError} kinds as chat, never carrying the key or a vendor's words. The length that
 * comes back may differ from `dimensions`.
 * Keep this dependency-free: a worker and Next import it alike.
 */

import { postJson } from "./backend.ts";
import { AI_EMBED_CONTRACT_VERSION, AiError, type AdminEmbedRequest, type AdminEmbedResponse, type AiRetryPolicy, type EmbedInputType } from "./core.ts";
import type { AiProviderId } from "./providers.ts";

export interface EmbedRequest {
  input: readonly string[];
  inputType: EmbedInputType;
  /** The vector length the caller stores; sent only to a provider that shortens on request. */
  dimensions?: number;
  /** Attribution for Admin's meter; never sent to a vendor. */
  externalUserId?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Embedding {
  /** One per input, in the input's order. */
  vectors: number[][];
  /** The model that answered: the one named, or the one Admin routed to. */
  model: string;
  provider: string;
  usage: { inputTokens: number };
  latencyMs: number;
}

export interface EmbedBackend {
  readonly name: string;
  embed(request: EmbedRequest): Promise<Embedding>;
}

type FetchLike = typeof fetch;

const DEFAULT_TIMEOUT_MS = 60_000;

const root = (baseUrl: string) => baseUrl.replace(/\/+$/, "");

/**
 * One finite vector per input, all of one length. Anything else is refused rather than stored: a short or
 * reordered answer would file text under another text's meaning.
 */
function finishVectors(name: string, count: number, vectors: unknown): number[][] {
  const ok =
    Array.isArray(vectors) &&
    vectors.length === count &&
    vectors.every((v) => Array.isArray(v) && v.length > 0 && v.length === (vectors[0] as unknown[]).length && v.every((x) => typeof x === "number" && Number.isFinite(x)));
  if (!ok) throw new AiError(name, "upstream", `${name}_bad_vectors`);
  return vectors as number[][];
}

function refuseEmpty(name: string, request: EmbedRequest): void {
  if (request.input.length === 0) throw new AiError(name, "bad_request", `${name}_no_input`);
}

const tokens = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);

export interface OpenAiEmbedBackendOptions {
  name: string;
  apiKey: string;
  model: string;
  baseUrl: string;
  /** How this provider takes a vector length: OpenAI's `dimensions`, Mistral's `output_dimension`, or not at all. */
  dimensionsParam?: "dimensions" | "output_dimension" | null;
  /** Also send the key as `api-key` (Azure OpenAI), as the chat backend does for `openai-compatible`. */
  apiKeyHeader?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  retry?: AiRetryPolicy;
}

/** OpenAI, Mistral, and any server that speaks `/embeddings`. */
export function openAiEmbedBackend(options: OpenAiEmbedBackendOptions): EmbedBackend {
  const { name, apiKey, model, baseUrl, dimensionsParam = null, apiKeyHeader = false, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  return {
    name,
    async embed(request) {
      refuseEmpty(name, request);
      const body = {
        model,
        input: [...request.input],
        encoding_format: "float",
        ...(dimensionsParam && request.dimensions ? { [dimensionsParam]: request.dimensions } : {}),
      };
      const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${apiKey}`, ...(apiKeyHeader ? { "api-key": apiKey } : {}) };
      const { payload, latencyMs } = await postJson(name, fetchImpl, `${root(baseUrl)}/embeddings`, headers, JSON.stringify(body), request, timeoutMs, retry);
      const p = (payload ?? {}) as { data?: Array<{ index?: number; embedding?: unknown }>; model?: unknown; usage?: { prompt_tokens?: unknown; total_tokens?: unknown } };
      const rows = Array.isArray(p.data) ? [...p.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null;
      return {
        vectors: finishVectors(name, request.input.length, rows?.map((r) => r.embedding)),
        model: typeof p.model === "string" && p.model ? p.model : model,
        provider: name,
        usage: { inputTokens: tokens(p.usage?.prompt_tokens ?? p.usage?.total_tokens) },
        latencyMs,
      };
    },
  };
}

export interface KeyedEmbedBackendOptions {
  apiKey: string;
  model: string;
  baseUrl: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  retry?: AiRetryPolicy;
}

export function voyageEmbedBackend(options: KeyedEmbedBackendOptions): EmbedBackend {
  const { apiKey, model, baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  const name = "voyage";
  return {
    name,
    async embed(request) {
      refuseEmpty(name, request);
      const body = { model, input: [...request.input], input_type: request.inputType, ...(request.dimensions ? { output_dimension: request.dimensions } : {}) };
      const headers = { "content-type": "application/json", authorization: `Bearer ${apiKey}` };
      const { payload, latencyMs } = await postJson(name, fetchImpl, `${root(baseUrl)}/embeddings`, headers, JSON.stringify(body), request, timeoutMs, retry);
      const p = (payload ?? {}) as { data?: Array<{ index?: number; embedding?: unknown }>; model?: unknown; usage?: { total_tokens?: unknown } };
      const rows = Array.isArray(p.data) ? [...p.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : null;
      return {
        vectors: finishVectors(name, request.input.length, rows?.map((r) => r.embedding)),
        model: typeof p.model === "string" && p.model ? p.model : model,
        provider: name,
        usage: { inputTokens: tokens(p.usage?.total_tokens) },
        latencyMs,
      };
    },
  };
}

export function cohereEmbedBackend(options: KeyedEmbedBackendOptions): EmbedBackend {
  const { apiKey, model, baseUrl, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  const name = "cohere";
  return {
    name,
    async embed(request) {
      refuseEmpty(name, request);
      const body = {
        model,
        texts: [...request.input],
        input_type: request.inputType === "query" ? "search_query" : "search_document",
        embedding_types: ["float"],
        ...(request.dimensions ? { output_dimension: request.dimensions } : {}),
      };
      const headers = { "content-type": "application/json", authorization: `Bearer ${apiKey}` };
      const { payload, latencyMs } = await postJson(name, fetchImpl, `${root(baseUrl)}/embed`, headers, JSON.stringify(body), request, timeoutMs, retry);
      const p = (payload ?? {}) as { embeddings?: { float?: unknown }; meta?: { billed_units?: { input_tokens?: unknown } } };
      return {
        vectors: finishVectors(name, request.input.length, p.embeddings?.float),
        // Cohere's answer does not name the model; the one asked for is the one that answered.
        model,
        provider: name,
        usage: { inputTokens: tokens(p.meta?.billed_units?.input_tokens) },
        latencyMs,
      };
    },
  };
}

export interface AdminGatewayEmbedBackendOptions {
  baseUrl: string;
  /** App id as admin's `feedSecretFor()` recognizes it. */
  app: string;
  /** Returns `X-Codefox-Signature` for the path and body, from `signedGatewayPayload`, as chat's gateway backend. */
  signRequest: (timestamp: string, app: string, path: string, rawBody: string) => string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  /** Off unless given, as for chat: Admin's own limits answer 429s a retry cannot mend. */
  retry?: AiRetryPolicy;
}

export const ADMIN_EMBED_PATH = "/api/llm/embed";

/** Admin's gateway: signed, no model sent, and the answer names the model Admin routed to. */
export function adminGatewayEmbedBackend(options: AdminGatewayEmbedBackendOptions): EmbedBackend {
  const { baseUrl, app, signRequest, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = fetch, retry } = options;
  const name = "admin";
  return {
    name,
    async embed(request) {
      refuseEmpty(name, request);
      const body: AdminEmbedRequest = {
        v: AI_EMBED_CONTRACT_VERSION,
        input: [...request.input],
        inputType: request.inputType,
        ...(request.dimensions ? { dimensions: request.dimensions } : {}),
        requestId: crypto.randomUUID(),
        ...(request.externalUserId ? { externalUserId: request.externalUserId } : {}),
      };
      const rawBody = JSON.stringify(body);
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const headers = {
        "content-type": "application/json",
        "x-codefox-app": app,
        "x-codefox-timestamp": timestamp,
        "x-codefox-signature": signRequest(timestamp, app, ADMIN_EMBED_PATH, rawBody),
      };
      const { payload } = await postJson(name, fetchImpl, `${root(baseUrl)}${ADMIN_EMBED_PATH}`, headers, rawBody, request, timeoutMs, retry);
      const p = (payload ?? {}) as Partial<AdminEmbedResponse>;
      return {
        vectors: finishVectors(name, request.input.length, p.vectors),
        model: typeof p.model === "string" ? p.model : "",
        provider: typeof p.provider === "string" ? p.provider : name,
        usage: { inputTokens: tokens(p.usage?.inputTokens) },
        latencyMs: tokens(p.latencyMs),
      };
    },
  };
}

/** Throws for a provider that lists no `embed`. */
export function embedBackendFor(
  provider: AiProviderId,
  opts: { apiKey: string; model: string; baseUrl: string; timeoutMs?: number; fetchImpl?: FetchLike; retry?: AiRetryPolicy },
): EmbedBackend {
  switch (provider) {
    case "openai":
      return openAiEmbedBackend({ ...opts, name: "openai", dimensionsParam: "dimensions" });
    case "mistral":
      return openAiEmbedBackend({ ...opts, name: "mistral", dimensionsParam: "output_dimension" });
    case "openai-compatible":
      // Whether a server shortens vectors is unknown, and some refuse the field: never sent.
      return openAiEmbedBackend({ ...opts, name: "openai-compatible", apiKeyHeader: true });
    case "voyage":
      return voyageEmbedBackend(opts);
    case "cohere":
      return cohereEmbedBackend(opts);
    default:
      throw new Error(`${provider} does not embed`);
  }
}
