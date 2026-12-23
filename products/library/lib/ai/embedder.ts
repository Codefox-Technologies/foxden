/**
 * The one door from Library to an embedding model; `configured: false` where AI is off, so keyword search
 * stays as it was. Every vector is `VECTOR_DIMENSIONS` long, as `page_chunks.embedding` stores: a shorter
 * one is padded with zeros, which keeps cosine distance; a longer one is refused, because cutting it would
 * change what it means. Only lib/search/** reaches it (lib/ai/door.test.ts). No `server-only` import: the
 * extractor uses it too.
 */
import { adminGatewayEmbedBackend, AiError, resolveAiMode, type AiMode, type EmbedBackend, type EmbedInputType } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminConnected, env, type Env } from "@/lib/config/env";
import { LIBRARY_APP_ID } from "@/lib/suite/app";

/** What lib/search/** reads of a refusal and the mode, without importing `@codefox/shared/ai` itself (the door rule). */
export { AiError, type AiMode };

/** The length every stored vector has (`page_chunks.embedding vector(1024)`, 0052). */
const VECTOR_DIMENSIONS = 1024;

interface LibraryEmbedding {
  vectors: number[][];
  /** The model that answered: a stored vector is compared only with one from the same model. */
  model: string;
}

export interface LibraryEmbedder {
  readonly mode: AiMode;
  readonly configured: boolean;
  /** Always null: Admin's gateway chooses the model and says which on each answer. Kept for callers that key on it. */
  readonly model: string | null;
  embed(texts: string[], inputType: EmbedInputType, opts?: { asker?: { id: string }; timeoutMs?: number; signal?: AbortSignal }): Promise<LibraryEmbedding>;
}

function embedMode(e: Env = env()): AiMode {
  return resolveAiMode(e, { connected: adminConnected(e) }).mode;
}

function backendFor(e: Env, opts: { fetchImpl?: typeof fetch; timeoutMs?: number }): EmbedBackend | null {
  if (embedMode(e) !== "gateway") return null;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;
  return adminGatewayEmbedBackend({
    baseUrl: e.CODEFOX_AUTH_ORIGIN!,
    app: LIBRARY_APP_ID,
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
}

/** Each vector at `VECTOR_DIMENSIONS`: a short one padded with zeros, a long one refused. */
export function toStoredLength(vectors: number[][]): number[][] {
  return vectors.map((v) => {
    if (v.length > VECTOR_DIMENSIONS) throw new AiError("library", "bad_request", `library_vector_too_long:${v.length}`);
    return v.length === VECTOR_DIMENSIONS ? v : [...v, ...new Array<number>(VECTOR_DIMENSIONS - v.length).fill(0)];
  });
}

export function libraryEmbedder(opts: { env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): LibraryEmbedder {
  const e = opts.env ?? env();
  const backend = backendFor(e, opts);
  return {
    mode: embedMode(e),
    configured: backend !== null,
    model: null,
    async embed(texts, inputType, call = {}) {
      if (!backend) throw new AiError("library", "bad_request", "library_embeddings_off");
      const answer = await backend.embed({
        input: texts,
        inputType,
        dimensions: VECTOR_DIMENSIONS,
        ...(call.asker ? { externalUserId: call.asker.id } : {}),
        ...(call.timeoutMs ? { timeoutMs: call.timeoutMs } : {}),
        ...(call.signal ? { signal: call.signal } : {}),
      });
      // A vector is labelled by the model Admin says it routed to.
      return { vectors: toStoredLength(answer.vectors), model: answer.model || "unknown" };
    },
  };
}
