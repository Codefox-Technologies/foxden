import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { AI_EMBED_CONTRACT_VERSION, AiError, EMBED_MAX_INPUT_CHARS, EMBED_MAX_INPUTS } from "@codefox/shared/ai/core.ts";
import type { AdminEmbedRequest, AdminEmbedResponse } from "@codefox/shared/ai/core.ts";
import { embedBackendFor } from "@codefox/shared/ai/embed.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { resolveAudioRouting } from "@/modules/llm/audio-routing";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { embeddingProviderFor, embeddingShortens } from "@/modules/llm/pricing";
import { EMBED_SHARED_PROVIDER, isEmbedProvider, providerSpec } from "@/modules/llm/providers";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "@/modules/llm/usage";
import { authenticateGatewayRequest, safeSinkErrorCode } from "../gateway-auth";

/**
 * Text to vectors. The product sends no model: the app's `embed` tier chooses one of `EMBEDDING_MODELS`, and
 * the answer names it, so a product knows when its stored vectors came from another model.
 * The gates, limits and two-phase meter are `/complete`'s. A model whose vendor key is unset answers **503
 * `embed_not_configured`**, never a 500. `dimensions` goes only to a model that shortens its vectors.
 */
export const dynamic = "force-dynamic";

/** Must equal the path the client signs. */
const EMBED_PATH = "/api/llm/embed";

/** A provider credential in the request is a second key smuggled in. */
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

const embedSchema = z.object({
  v: z.literal(AI_EMBED_CONTRACT_VERSION),
  // No model: a request naming one is refused, never quietly re-routed.
  model: z.undefined().optional(),
  input: z.array(z.string().min(1).max(EMBED_MAX_INPUT_CHARS)).min(1).max(EMBED_MAX_INPUTS),
  inputType: z.enum(["document", "query"]),
  dimensions: z.number().int().min(1).max(4096).optional(),
  requestId: z.string().min(1).max(200),
  // Attribution only: never sent to the vendor.
  externalUserId: z.string().min(1).max(200).optional(),
});

/** 429 waits, 504 retries, a vendor's other 4xx is a verdict on the input. */
function statusFor(error: unknown): number {
  if (!(error instanceof AiError)) return 502;
  if (error.kind === "rate_limit") return 429;
  if (error.kind === "timeout") return 504;
  if (error.kind === "bad_request") return 422;
  return 502;
}

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: EMBED_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;

  if (typeof json !== "object" || json === null || (json as { v?: unknown }).v !== AI_EMBED_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }
  const parsed = embedSchema.safeParse(json);
  if (!parsed.success) return refuse("bad_body", 400);
  // Annotated against the shared contract, so a drift fails `tsc`.
  const body: AdminEmbedRequest = parsed.data;

  const { model } = await resolveAudioRouting(db, app, "embed");
  const spec = providerSpec(embeddingProviderFor(model) ?? "");
  if (!spec || !isEmbedProvider(spec)) return refuse("model_not_allowed", 400);

  // Limits BEFORE the meter row, as on every route.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app, body.externalUserId ?? null)]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) return refuse(decision.code, decision.status);

  // A key pasted in Admin answers before the vendor's env key.
  const config = providerCredentials(spec.id, await loadStoredProviderKeys(db));
  if (!config) return refuse("embed_not_configured", 503);

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, { app, tier: "embed", model, externalUserId: body.externalUserId ?? null, requestId: body.requestId });
  } catch (error) {
    if (error instanceof DuplicateUsageRequestError) return refuse("duplicate_request", 409);
    throw error;
  }

  const startedAt = Date.now();
  const backend = embedBackendFor(EMBED_SHARED_PROVIDER[spec.id], { apiKey: config.apiKey, model, baseUrl: config.baseUrl });
  let answer;
  try {
    answer = await backend.embed({
      input: body.input,
      inputType: body.inputType,
      ...(body.dimensions && embeddingShortens(model) ? { dimensions: body.dimensions } : {}),
    });
  } catch (error) {
    const errorCode = safeSinkErrorCode(error);
    await finishUsage(db, usageHandle, model, { status: "failed", errorCode }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording an embed failure", finishError);
    });
    return refuse(errorCode, statusFor(error));
  }

  await finishUsage(db, usageHandle, model, { status: "succeeded", embedTokens: answer.usage.inputTokens }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording an embed success", finishError);
  });

  const response: AdminEmbedResponse = {
    v: body.v,
    vectors: answer.vectors,
    model,
    provider: spec.id,
    usage: answer.usage,
    latencyMs: Date.now() - startedAt,
  };
  return NextResponse.json(response, { headers: { "cache-control": "no-store" } });
}
