import { NextResponse } from "next/server";
import { z } from "zod/v3";
import { AI_IMAGE_CONTRACT_VERSION, AiError, IMAGE_MAX_PROMPT_CHARS, IMAGE_SIZES } from "@codefox/shared/ai/core.ts";
import type { AdminImageRequest, AdminImageResponse } from "@codefox/shared/ai/core.ts";
import { IMAGE_VENDOR_TIMEOUT_MS, imageBackendFor } from "@codefox/shared/ai/image.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { resolveAudioRouting } from "@/modules/llm/audio-routing";
import { findRepeat, IN_PROGRESS_HEADERS, keepAnswer, keepsAnswer, REPLAY_HEADERS, replayedErrorCode, type Repeat } from "@/modules/llm/kept-answers";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { imageProviderFor, imageSizesFor, priceImages } from "@/modules/llm/pricing";
import { IMAGE_SHARED_PROVIDER, isImageProvider, providerSpec } from "@/modules/llm/providers";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { offersImages } from "@/modules/llm/readiness";
import { vendorTimeoutMs } from "@/modules/llm/service";
import { beginUsage, DuplicateUsageRequestError, finishUsage } from "@/modules/llm/usage";
import { authenticateGatewayRequest, safeSinkErrorCode } from "../gateway-auth";

/**
 * One prompt to one picture. The product sends no model: the app's `image` tier chooses one of `IMAGE_MODELS`,
 * and the answer names it. The gates, limits and two-phase meter are `/embed`'s.
 * The prompt is never stored or logged. The picture is kept only when the request asks (`keepForRepeat`, 30
 * minutes at most), to answer a repeat of the same request id and person; a timeout is never kept.
 * Only apps that offer pictures (`offersImages`), so a key saved for one product's search never draws for
 * another. An unset vendor key answers **503 `image_not_configured`**, never a 500. The vendor call is held
 * inside `deadlineMs`, so no picture is billed after its caller gave up.
 */
export const dynamic = "force-dynamic";

/** Must equal the path the client signs. */
const IMAGE_PATH = "/api/llm/image";

/** A provider credential in the request is a second key smuggled in. */
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

/** A prompt of 2,000 characters is at most about 12 KB of JSON with every character escaped. */
const IMAGE_MAX_BODY_BYTES = 16_384;

const imageSchema = z.object({
  v: z.literal(AI_IMAGE_CONTRACT_VERSION),
  // No model: a request naming one is refused, never quietly re-routed.
  model: z.undefined().optional(),
  prompt: z
    .string()
    .min(1)
    .max(IMAGE_MAX_PROMPT_CHARS)
    .refine((p) => p.trim().length > 0),
  size: z.enum(IMAGE_SIZES),
  requestId: z.string().min(1).max(200),
  // The caller's own patience in ms, as on /complete.
  deadlineMs: z.number().positive().finite().optional(),
  // Keep the picture briefly for a repeat of the same id, as on /complete.
  keepForRepeat: z.boolean().optional(),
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
  const auth = await authenticateGatewayRequest(request, { path: IMAGE_PATH, forbiddenHeaders: PROVIDER_HEADERS, maxBytes: IMAGE_MAX_BODY_BYTES });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;
  if (!offersImages(app)) return refuse("images_not_offered", 403);

  /** Never a second picture or meter row. */
  const answerRepeat = (repeat: Repeat) => {
    if (repeat.kind === "in_progress") return refuse("in_progress", 409, { ...IN_PROGRESS_HEADERS });
    if (repeat.kind === "duplicate") return refuse("duplicate_request", 409);
    if (repeat.status !== 200) return refuse(replayedErrorCode(repeat.answer), repeat.status);
    return new NextResponse(repeat.answer, { status: 200, headers: REPLAY_HEADERS });
  };

  if (typeof json !== "object" || json === null || (json as { v?: unknown }).v !== AI_IMAGE_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }
  const parsed = imageSchema.safeParse(json);
  if (!parsed.success) return refuse("bad_body", 400);
  // Annotated against the shared contract, so a drift fails `tsc`.
  const body: AdminImageRequest = parsed.data;

  // Before the limits: the first picture may have been the one that reached a ceiling, and its repeat spends
  // nothing.
  const asker = body.externalUserId ?? null;
  const repeat = await findRepeat(db, app, body.requestId, asker);
  if (repeat) return answerRepeat(repeat);

  const { model } = await resolveAudioRouting(db, app, "image");
  const spec = providerSpec(imageProviderFor(model) ?? "");
  if (!spec || !isImageProvider(spec)) return refuse("model_not_allowed", 400);
  // Refused before the limits and the meter, never drawn at another size. `/status` names the sizes
  // (`imageSizes`).
  if (!imageSizesFor(model).includes(body.size)) return refuse("size_not_offered", 400);

  // Limits BEFORE the meter row, as on every route.
  const [limits, usageSnapshot] = await Promise.all([resolveAppLimits(db, app), usageEnforcementSnapshot(db, app, body.externalUserId ?? null)]);
  // After the app's whole AI switch (`app_disabled` says more) and before the ceilings.
  if (limits.enabled && !limits.imagesEnabled) return refuse("images_disabled", 403);
  const decision = evaluateLimits(limits, usageSnapshot);
  if (!decision.allowed) return refuse(decision.code, decision.status);

  // A key pasted in Admin answers before the vendor's env key.
  const config = providerCredentials(spec.id, await loadStoredProviderKeys(db));
  if (!config) return refuse("image_not_configured", 503);

  let usageHandle;
  try {
    usageHandle = await beginUsage(db, { app, tier: "image", model, externalUserId: body.externalUserId ?? null, requestId: body.requestId });
  } catch (error) {
    // A repeat that reached the meter row alongside the first call.
    if (error instanceof DuplicateUsageRequestError) return answerRepeat((await findRepeat(db, app, body.requestId, asker)) ?? { kind: "duplicate" });
    throw error;
  }

  const startedAt = Date.now();
  const backend = imageBackendFor(IMAGE_SHARED_PROVIDER[spec.id], { apiKey: config.apiKey, model, baseUrl: config.baseUrl });
  let picture;
  try {
    picture = await backend.generate({
      prompt: body.prompt,
      size: body.size,
      // The vendor's own 120 s, held inside the caller's patience.
      timeoutMs: vendorTimeoutMs(IMAGE_VENDOR_TIMEOUT_MS, body.deadlineMs),
    });
  } catch (error) {
    const errorCode = safeSinkErrorCode(error);
    const status = statusFor(error);
    // A refusal is kept, when asked, before the row is finished, so a repeat is told the same. A timeout (504), a
    // busy vendor or an outage is never kept: a repeat is `duplicate_request`.
    if (keepsAnswer({ app, asked: body.keepForRepeat, externalUserId: asker }, status)) {
      await keepAnswer(db, { app, requestId: body.requestId, externalUserId: asker, status, answer: JSON.stringify({ error: errorCode }) });
    }
    await finishUsage(db, usageHandle, model, { status: "failed", errorCode }).catch((finishError) => {
      console.error("llm gateway: finishUsage threw while recording an image failure", finishError);
    });
    return refuse(errorCode, status);
  }

  // The same table and inputs `finishUsage` prices the row with, so the answer and the meter agree. Left
  // unpriced when the vendor gave no token count.
  const cost = priceImages(model, body.size, 1, picture.usage)?.costMicroUsd;
  const response: AdminImageResponse = {
    v: body.v,
    image_base64: Buffer.from(picture.bytes).toString("base64"),
    mime: "image/png",
    model,
    provider: spec.id,
    latencyMs: Date.now() - startedAt,
    ...(cost !== undefined ? { cost_micro_usd: cost } : {}),
  };
  const answer = JSON.stringify(response);
  // Kept before the row is finished, so a repeat never finds a finished row without its picture.
  if (keepsAnswer({ app, asked: body.keepForRepeat, externalUserId: asker }, 200)) await keepAnswer(db, { app, requestId: body.requestId, externalUserId: asker, status: 200, answer });
  await finishUsage(db, usageHandle, model, { status: "succeeded", images: 1, size: body.size, ...(picture.usage ? { imageUsage: picture.usage } : {}) }).catch((finishError) => {
    console.error("llm gateway: finishUsage threw while recording an image success", finishError);
  });
  return new NextResponse(answer, { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
