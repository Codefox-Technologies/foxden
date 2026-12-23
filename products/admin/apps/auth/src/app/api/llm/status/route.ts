import { NextResponse } from "next/server";
import { AI_STATUS_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { AdminGatewayStatus, ModelTier } from "@codefox/shared/ai/core.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys, type StoredProviderKeys } from "@/modules/llm/keys";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { audioModelProvider, resolveAudioRouting, type AudioTier } from "@/modules/llm/audio-routing";
import { resolveRouting } from "@/modules/llm/policy";
import { imageSizesFor, providerForModel, transcriptionModels } from "@/modules/llm/pricing";
import { isChatProvider, isImageProvider, providerSpec } from "@/modules/llm/providers";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { offersImages } from "@/modules/llm/readiness";
import { authenticateGatewayRequest } from "../gateway-auth";

/**
 * What `/complete` and `/transcribe` would do for the calling app right now, without a provider call or a
 * usage row. The `image` tier is configured only as `/image` would serve it: an app offered pictures, its
 * pictures switch on, the vendor's key held.
 * Signed, so an unauthenticated caller learns nothing about this deployment's keys, limits or routing.
 */
export const dynamic = "force-dynamic";

const STATUS_PATH = "/api/llm/status";
const PROVIDER_HEADERS = ["x-api-key", "authorization", "anthropic-version"] as const;
const TIERS: readonly ModelTier[] = ["fast", "best", "realtime"];

function chatConfigured(model: string, stored: StoredProviderKeys): boolean {
  const spec = providerSpec(providerForModel(model) ?? "");
  return spec !== null && isChatProvider(spec) && providerCredentials(spec.id, stored) !== null;
}

async function imageRoute(app: Parameters<typeof resolveAudioRouting>[1], stored: StoredProviderKeys) {
  const { model } = await resolveAudioRouting(db, app, "image");
  const spec = providerSpec(audioModelProvider("image", model) ?? "");
  return { tier: "image" as const, model, configured: spec !== null && isImageProvider(spec) && providerCredentials(spec.id, stored) !== null };
}

async function audioRoute(app: Parameters<typeof resolveAudioRouting>[1], tier: AudioTier, stored: StoredProviderKeys) {
  const { model } = await resolveAudioRouting(db, app, tier);
  const spec = providerSpec(audioModelProvider(tier, model) ?? "");
  return { model, configured: spec?.kind === "openai" && providerCredentials(spec.id, stored) !== null };
}

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: STATUS_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;
  if (typeof json !== "object" || json === null || (json as { v?: unknown }).v !== AI_STATUS_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }

  const stored = await loadStoredProviderKeys(db);
  const [limits, usage, routes, image, transcribe, speak] = await Promise.all([
    resolveAppLimits(db, app),
    usageEnforcementSnapshot(db, app),
    Promise.all(TIERS.map(async (tier) => ({ tier, model: (await resolveRouting(db, app, tier)).model }))),
    imageRoute(app, stored),
    audioRoute(app, "transcribe", stored),
    audioRoute(app, "speak", stored),
  ]);
  const decision = evaluateLimits(limits, usage);
  // Refused while not offered or switched off, whatever the key.
  const imageServed = offersImages(app) && limits.imagesEnabled;

  const status: AdminGatewayStatus = {
    v: AI_STATUS_CONTRACT_VERSION,
    limit: decision.allowed ? { allowed: true } : { allowed: false, code: decision.code },
    limits: {
      enabled: limits.enabled,
      dailyCallLimit: limits.dailyCallLimit,
      dailyCalls: usage.dailyCalls,
      monthlySpendLimitUsd: limits.monthlySpendLimitMicroUsd / 1_000_000,
      monthlySpendUsd: usage.monthlySpendMicroUsd / 1_000_000,
      configured: limits.configured,
    },
    tiers: [
      ...routes.map(({ tier, model }) => ({ tier, model, configured: chatConfigured(model, stored) })),
      { ...image, configured: image.configured && imageServed },
    ],
    transcription: transcriptionModels().map(({ model, provider }) => ({
      model,
      configured: providerSpec(provider)?.kind === "openai" && providerCredentials(provider, stored) !== null,
    })),
    transcribe,
    speak,
    imageSizes: imageSizesFor(image.model),
  };
  return NextResponse.json(status, { headers: { "cache-control": "no-store" } });
}
