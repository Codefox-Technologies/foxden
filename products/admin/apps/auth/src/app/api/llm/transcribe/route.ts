import { boundedArray } from "@codefox/shared/validation/bounded-array";
import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { AI_TRANSCRIBE_CONTRACT_VERSION, capVocabulary, TRANSCRIBE_MAX_AUDIO_BYTES } from "@codefox/shared/ai/core.ts";
import type { AdminTranscribeRequest, AdminTranscribeRequestV1, AdminTranscribeResponse } from "@codefox/shared/ai/core.ts";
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
 * `POST /api/llm/transcribe` — speech-to-text through the gateway, so the
 * estate's one Groq key stays here. Cape Calls sends each channel of a call
 * (or each ≤ 24 MB piece of a long one), Fennec each call recording, and each
 * gets Whisper's timed segments back.
 *
 * The body is the audio and the metadata rides in `x-codefox-transcribe` — the
 * signature covers both (`../gateway-auth.ts`). Everything else that makes
 * `/complete` safe applies unchanged: per-app limits (`evaluateLimits`), the
 * two-phase meter into `llm_usage` (tier `transcribe`, migration 0029, billed
 * by audio length at `pricing.ts`'s per-hour rate), and refusals logged as
 * `[llm-gateway] refused` with app, code and status only.
 *
 * **v2 names no model**, like `/complete`: the app's
 * `transcribe` route (`audio-routing.ts`, edited in Usage) chooses one of
 * `TRANSCRIPTION_MODELS`, and the answer says which. It may carry a vocabulary
 * hint, capped here (`capVocabulary`) and sent as Whisper's `prompt`.
 * **v1 is still accepted for one release** — it names its model, allowlisted
 * by `TRANSCRIPTION_MODELS` exactly as before — so this route can deploy
 * before the products that call it.
 */
export const dynamic = "force-dynamic";

/** Matches the client's signed path. */
const TRANSCRIBE_PATH = "/api/llm/transcribe";

/** A Groq credential is a bearer token, and an Anthropic one an `x-api-key`:
 *  either on the request is a second credential smuggled in. */
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

/** The version this route still accepts from callers that predate audio routing. */
const LEGACY_VERSION = 1;

const common = {
  language: z.string().regex(/^[a-z]{2,3}$/).optional(),
  temperature: z.number().min(0).max(1).optional(),
  requestId: z.string().min(1).max(200),
  // Attribution only, as on /complete.
  externalUserId: z.string().min(1).max(200).optional(),
};

/** v2: no model (a request naming one is refused, not quietly re-routed), and an optional vocabulary. */
const metaSchemaV2 = z.object({
  v: z.literal(AI_TRANSCRIBE_CONTRACT_VERSION),
  model: z.undefined().optional(),
  // Generous here and capped below: the header's own 4 KB is the hard bound.
  vocabulary: boundedArray(z.string().max(500), 500).optional(),
  ...common,
});

const metaSchemaV1 = z.object({ v: z.literal(LEGACY_VERSION), model: z.string().min(1).max(100), ...common });

/**
 * What the caller should do, as a status: a 429 waits, a 504 / 502 retries
 * (an outage, or this deployment's own key refused — fixable without the
 * caller), and any other vendor 4xx is a verdict on the audio itself — 422,
 * so a caller does not resend what will be refused the same way.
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
  if (wireVersion !== AI_TRANSCRIBE_CONTRACT_VERSION && wireVersion !== LEGACY_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }

  // Annotated against the shared contract so a drift fails `tsc`.
  let body: AdminTranscribeRequest | AdminTranscribeRequestV1;
  let model: string;
  let vocabulary: string[] = [];
  if (wireVersion === LEGACY_VERSION) {
    const parsed = metaSchemaV1.safeParse(meta);
    if (!parsed.success) return refuse("bad_body", 400);
    const v1: AdminTranscribeRequestV1 = parsed.data;
    body = v1;
    // v1 names its model: allowlisted (below), as before routing existed.
    model = v1.model;
  } else {
    const parsed = metaSchemaV2.safeParse(meta);
    if (!parsed.success) return refuse("bad_body", 400);
    const { model: _none, ...v2 } = parsed.data;
    body = v2 satisfies AdminTranscribeRequest;
    vocabulary = capVocabulary(v2.vocabulary ?? []);
    model = (await resolveAudioRouting(db, app, "transcribe")).model;
  }

  const providerId = transcriptionProviderFor(model);
  if (!providerId) {
    return refuse("model_not_allowed", 400);
  }

  // Limits BEFORE the meter row — same order and reasoning as /complete.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app)]);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) {
    return refuse(decision.code, decision.status);
  }

  // Only an OpenAI-dialect vendor has `/audio/transcriptions`.
  const provider = providerSpec(providerId);
  if (!provider || provider.kind !== "openai") {
    return refuse("provider_kind_mismatch", 503);
  }
  // A key pasted on the AI gateway page answers before the vendor's env key.
  const config = providerCredentials(provider.id, await loadStoredProviderKeys(db));
  if (!config) {
    // The env var to set is the routed model's vendor key — GROQ_API_KEY for Whisper.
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

  // Billed by the length the vendor says it heard. A reply without one meters
  // as zero audio, which `priceAudio` raises to the vendor's per-request floor.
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
