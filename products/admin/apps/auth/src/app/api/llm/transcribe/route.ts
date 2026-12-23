import { boundedArray } from "@codefox/shared/validation/bounded-array";
import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { AI_TRANSCRIBE_CONTRACT_VERSION, capVocabulary, TRANSCRIBE_MAX_AUDIO_BYTES } from "@codefox/shared/ai/core.ts";
import type { AdminTranscribeRequest, AdminTranscribeResponse } from "@codefox/shared/ai/core.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { resolveAudioRouting } from "@/modules/llm/audio-routing";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { transcriptionProviderFor } from "@/modules/llm/pricing";
import { providerSpec } from "@/modules/llm/providers";
import { audioFileFor, transcribeViaOpenAiCompatible, TranscribeUpstreamError } from "@/modules/llm/transcription";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "@/modules/llm/usage";
import { authenticateTranscribeRequest, safeSinkErrorCode } from "../gateway-auth";

/**
 * Speech to text. The body is the audio and the metadata rides in `x-codefox-transcribe`; the signature covers
 * both (`../gateway-auth.ts`). Limits and the two-phase meter are `/complete`'s, billed by audio length.
 * v2 names no model: the app's `transcribe` route chooses one, and the answer says which. A vocabulary hint is
 * capped here (`capVocabulary`) and sent as Whisper's `prompt`.
 */
export const dynamic = "force-dynamic";

/** Must equal the path the client signs. */
const TRANSCRIBE_PATH = "/api/llm/transcribe";

/** Either is a second credential smuggled in. */
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

const common = {
  language: z.string().regex(/^[a-z]{2,3}$/).optional(),
  temperature: z.number().min(0).max(1).optional(),
  requestId: z.string().min(1).max(200),
  // Attribution only, as on /complete.
  externalUserId: z.string().min(1).max(200).optional(),
};

/** No model: a request naming one is refused, not quietly re-routed. */
const metaSchemaV2 = z.object({
  v: z.literal(AI_TRANSCRIBE_CONTRACT_VERSION),
  model: z.undefined().optional(),
  vocabulary: boundedArray(z.string().max(500), 500).optional(),
  ...common,
});

/**
 * 429 waits, 504 and 502 retry (an outage, or our own key refused), and any other vendor 4xx is a verdict on
 * the audio: 422, so a caller does not resend what will be refused again.
 */
function statusForUpstream(code: string): number {
  if (code === "upstream_rate_limited") return 429;
  if (code === "upstream_timeout" || code === "upstream_408") return 504;
  const vendor = /^upstream_(\d{3})$/.exec(code);
  const status = vendor ? Number(vendor[1]) : 0;
  if (status >= 400 && status < 500 && status !== 401 && status !== 403) return 422;
  return 502;
}

export async function POST(request: Request) {
  const auth = await authenticateTranscribeRequest(request, {
    path: TRANSCRIBE_PATH,
    forbiddenHeaders: PROVIDER_HEADERS,
    maxBytes: TRANSCRIBE_MAX_AUDIO_BYTES,
  });
  if (!auth.ok) return auth.response;
  const { app, meta, audio, refuse } = auth;

  const wireVersion = typeof meta === "object" && meta !== null ? (meta as { v?: unknown }).v : undefined;
  if (wireVersion !== AI_TRANSCRIBE_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }

  const parsed = metaSchemaV2.safeParse(meta);
  if (!parsed.success) return refuse("bad_body", 400);
  const { model: _none, ...v2 } = parsed.data;
  // Annotated against the shared contract, so a drift fails `tsc`.
  const body: AdminTranscribeRequest = v2;
  const vocabulary = capVocabulary(v2.vocabulary ?? []);
  const model = (await resolveAudioRouting(db, app, "transcribe")).model;

  const providerId = transcriptionProviderFor(model);
  if (!providerId) {
    return refuse("model_not_allowed", 400);
  }

  // Limits BEFORE the meter row, as on /complete.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app, body.externalUserId ?? null)]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refuse(decision.code, decision.status);
  }

  // Only an OpenAI-dialect vendor has `/audio/transcriptions`.
  const provider = providerSpec(providerId);
  if (!provider || provider.kind !== "openai") {
    return refuse("provider_kind_mismatch", 503);
  }
  // A key pasted in Admin answers before the vendor's env key.
  const config = providerCredentials(provider.id, await loadStoredProviderKeys(db));
  if (!config) {
    return refuse("provider_not_configured", 503);
  }

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, {
      app,
      tier: "transcribe",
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
  let result;
  try {
    result = await transcribeViaOpenAiCompatible(config, model, {
      audio,
      language: body.language,
      temperature: body.temperature,
      ...(vocabulary.length ? { prompt: vocabulary.join(", ") } : {}),
      file: audioFileFor(request.headers.get("content-type")),
    });
  } catch (error) {
    const errorCode = safeSinkErrorCode(error);
    await finishUsage(db, usageHandle, model, { status: "failed", errorCode }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording a transcribe failure", finishError);
    });
    const retryAfter = error instanceof TranscribeUpstreamError ? error.retryAfter : undefined;
    return refuse(errorCode, statusForUpstream(errorCode), retryAfter ? { "retry-after": retryAfter } : undefined);
  }

  // Billed by the length the vendor says it heard. Without one it meters as zero audio, which `priceAudio`
  // raises to the vendor's per-request floor.
  await finishUsage(db, usageHandle, model, {
    status: "succeeded",
    audioMs: Math.round((result.duration ?? 0) * 1000),
  }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording a transcribe success", finishError);
  });

  const response: AdminTranscribeResponse = {
    v: body.v,
    model,
    provider: provider.id,
    language: result.language,
    duration: result.duration,
    segments: result.segments,
    latencyMs: Date.now() - startedAt,
  };
  return NextResponse.json(response);
}
