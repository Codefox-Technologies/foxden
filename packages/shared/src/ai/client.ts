/**
 * The one seam every Codefox model call goes through: picks a backend and
 * normalizes JSON-schema output. Prompts stay in the products.
 */

import {
  extractJsonObject,
  EMPTY_USAGE,
  unwrapSchemaEnvelope,
  jsonSchemaInstruction,
  type CompletionRequest,
  type DetailedCompletion,
} from "./core.ts";
import type { LlmBackend } from "./backend.ts";

export interface LlmClient {
  /** False when no backend is available — callers should degrade, not throw. */
  readonly configured: boolean;
  readonly provider: string;
  complete(request: CompletionRequest): Promise<string>;
  completeDetailed(request: CompletionRequest): Promise<DetailedCompletion>;
}

export interface CreateLlmClientOptions {
  /** First wins; pass only backends whose credentials are present. */
  backends: LlmBackend[];
  /** Honoured only when present in `backends`; otherwise falls through. */
  preference?: string;
}

export function createLlmClient(options: CreateLlmClientOptions): LlmClient {
  const { backends, preference } = options;
  const pref = (preference ?? "").trim().toLowerCase();
  const chosen = (pref ? backends.find((b) => b.name === pref) : undefined) ?? backends[0];

  if (!chosen) {
    return {
      configured: false,
      provider: "none",
      async complete() {
        throw new Error("no_ai_provider_configured");
      },
      async completeDetailed() {
        throw new Error("no_ai_provider_configured");
      },
    };
  }

  return {
    configured: true,
    provider: chosen.name,
    async complete(request) {
      if (!request.schema || chosen.nativeJsonSchema) {
        return chosen.complete(request);
      }
      // A mangled reply throws so half-parsed output never reaches a user-visible field.
      const text = await chosen.complete({
        ...request,
        system: request.system + jsonSchemaInstruction(request.schema.name, request.schema.schema),
      });
      const json = extractJsonObject(text);
      if (!json) throw new Error(`${chosen.name}_schema_parse_failed`);
      return unwrapSchemaEnvelope(json, request.schema.name, request.schema.schema);
    },
    async completeDetailed(request) {
      if (chosen.completeDetailed) return chosen.completeDetailed(request);
      const startedAt = Date.now();
      const text = await chosen.complete(request);
      return { text, provider: chosen.name, model: "", latencyMs: Date.now() - startedAt, usage: { ...EMPTY_USAGE } };
    },
  };
}

/** `complete` + `JSON.parse`; unvalidated — check with zod at the call site. */
export async function completeJson<T>(
  client: LlmClient,
  request: CompletionRequest & { schema: NonNullable<CompletionRequest["schema"]> },
): Promise<T> {
  return JSON.parse(await client.complete(request)) as T;
}
