import { z } from "zod/v3";
import { AI_SPEAK_CONTRACT_VERSION, SPEAK_MAX_CHARS, SPEAK_META_HEADER } from "@codefox/shared/ai/core.ts";
import type { AdminSpeakRequest, AdminSpeakResponseMeta } from "@codefox/shared/ai/core.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { resolveAudioRouting } from "@/modules/llm/audio-routing";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { isSpeechVoice, speechProviderFor } from "@/modules/llm/pricing";
import { providerSpec } from "@/modules/llm/providers";
import { speakViaOpenAiCompatible, speechBudgetReserved, SpeakUpstreamError } from "@/modules/llm/speech";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "@/modules/llm/usage";
import { authenticateGatewayRequest, safeSinkErrorCode } from "../gateway-auth";

/**
 * Text to speech, answered as WAV with its metadata in `x-codefox-speak`; at most `SPEAK_MAX_CHARS`, the
 * vendor's own ceiling. The gates, limits and two-phase meter are `/complete`'s.
 * Speech never spends the last 20% of the app's daily calls (429 `speech_budget_reserved`), so previews cannot
 * crowd out live transcripts and summaries.
 * v2 names a voice and no model: the app's `speak` route chooses the model and the voice must be one of that
 * model's. An unset vendor key answers **503 `speech_not_configured`**, never a 500.
 */
export const dynamic = "force-dynamic";

/** Must equal the path the client signs. */
const SPEAK_PATH = "/api/llm/speak";

/** Either is a second credential smuggled in. */
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

const common = {
  voice: z.string().min(1).max(40),
  input: z.string().max(SPEAK_MAX_CHARS).refine((s) => s.trim().length > 0, "empty"),
  requestId: z.string().min(1).max(200),
  // Attribution only: never sent to the vendor.
  externalUserId: z.string().min(1).max(200).optional(),
};

/** No model: a request naming one is refused, not quietly re-routed. */
const speakSchemaV2 = z.object({ v: z.literal(AI_SPEAK_CONTRACT_VERSION), model: z.undefined().optional(), ...common });

/** 429 waits, 504 and 502 retry, any other vendor 4xx is a verdict on the text: 422. */
function statusForUpstream(code: string): number {
  if (code === "upstream_rate_limited") return 429;
  if (code === "upstream_timeout" || code === "upstream_408") return 504;
  const vendor = /^upstream_(\d{3})$/.exec(code);
  const status = vendor ? Number(vendor[1]) : 0;
  if (status >= 400 && status < 500 && status !== 401 && status !== 403) return 422;
  return 502;
}

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: SPEAK_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;

  const wireVersion = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (wireVersion !== AI_SPEAK_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }
  const parsed = speakSchemaV2.safeParse(json);
  if (!parsed.success) {
    const tooLong = parsed.error.issues.some((issue) => issue.path[0] === "input" && issue.code === "too_big");
    return refuse(tooLong ? "input_too_long" : "bad_body", tooLong ? 413 : 400);
  }
  // Annotated against the shared contract, so a drift fails `tsc`.
  const body: AdminSpeakRequest = parsed.data;
  const model = (await resolveAudioRouting(db, app, "speak")).model;

  const providerId = speechProviderFor(model);
  if (!providerId) {
    return refuse("model_not_allowed", 400);
  }
  if (!isSpeechVoice(model, body.voice)) {
    return refuse("voice_not_allowed", 400);
  }

  // Limits BEFORE the meter row, as on /complete.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app, body.externalUserId ?? null)]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refuse(decision.code, decision.status);
  }
  if (speechBudgetReserved(limits, usageSnapshot)) {
    return refuse("speech_budget_reserved", 429);
  }

  const provider = providerSpec(providerId);
  if (!provider || provider.kind !== "openai") {
    return refuse("provider_kind_mismatch", 503);
  }
  // A key pasted in Admin answers before the vendor's env key.
  const config = providerCredentials(provider.id, await loadStoredProviderKeys(db));
  if (!config) {
    // Named for what the product lacks, a voice, so its admin screen can say which key to add.
    return refuse("speech_not_configured", 503);
  }

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, {
      app,
      tier: "speak",
      model,
      externalUserId: body.externalUserId ?? null,
      requestId: body.requestId,
    });
  } catch (error) {
    if (error instanceof DuplicateUsageRequestError) {
      return refuse("duplicate_request", 409);
    }
    throw error;
  }

  const startedAt = Date.now();
  let audio: Uint8Array;
  try {
    audio = await speakViaOpenAiCompatible(config, model, { text: body.input, voice: body.voice });
  } catch (error) {
    const errorCode = safeSinkErrorCode(error);
    await finishUsage(db, usageHandle, model, { status: "failed", errorCode }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording a speak failure", finishError);
    });
    const retryAfter = error instanceof SpeakUpstreamError ? error.retryAfter : undefined;
    return refuse(errorCode, statusForUpstream(errorCode), retryAfter ? { "retry-after": retryAfter } : undefined);
  }

  const characters = body.input.length;
  await finishUsage(db, usageHandle, model, { status: "succeeded", speechChars: characters }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording a speak success", finishError);
  });

  const meta: AdminSpeakResponseMeta = {
    v: body.v,
    model,
    voice: body.voice,
    provider: provider.id,
    characters,
    latencyMs: Date.now() - startedAt,
  };
  return new Response(audio as unknown as BodyInit, {
    status: 200,
    headers: {
      "content-type": "audio/wav",
      "content-length": String(audio.byteLength),
      "cache-control": "no-store",
      [SPEAK_META_HEADER]: JSON.stringify(meta),
    },
  });
}
