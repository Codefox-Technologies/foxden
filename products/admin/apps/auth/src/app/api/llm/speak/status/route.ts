import { NextResponse } from "next/server";
import { AI_SPEAK_CONTRACT_VERSION } from "@codefox/shared/ai/core.ts";
import type { AdminSpeakStatus } from "@codefox/shared/ai/core.ts";
import { providerCredentials } from "@/config/env";
import { db } from "@/db/client";
import { loadStoredProviderKeys } from "@/modules/llm/keys";
import { resolveAudioRouting } from "@/modules/llm/audio-routing";
import { evaluateLimits, resolveAppLimits } from "@/modules/llm/limits";
import { usageEnforcementSnapshot } from "@/modules/llm/queries";
import { speechModels, speechProviderFor, speechVoices } from "@/modules/llm/pricing";
import { speechBudgetReserved } from "@/modules/llm/speech";
import { authenticateGatewayRequest } from "../../gateway-auth";

/**
 * Whether `/speak` would serve this app right now, without a speech request or a usage row. `models` and
 * `configured` are the shape v1 callers read: keep the answer additive. Signed, so an unauthenticated caller
 * learns nothing about the keys here.
 */
export const dynamic = "force-dynamic";

const STATUS_PATH = "/api/llm/speak/status";
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: STATUS_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;
  const v = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (v !== AI_SPEAK_CONTRACT_VERSION) {
    return refuse("contract_version_mismatch", 400);
  }

  const [limits, usageSnapshot, routed] = await Promise.all([
    resolveAppLimits(db, app),
    usageEnforcementSnapshot(db, app),
    resolveAudioRouting(db, app, "speak"),
  ]);
  const decision = evaluateLimits(limits, usageSnapshot);
  const stored = await loadStoredProviderKeys(db);
  const models = speechModels().filter((m) => providerCredentials(m.provider, stored) !== null);
  const routedProvider = speechProviderFor(routed.model);

  const status: AdminSpeakStatus = {
    v: AI_SPEAK_CONTRACT_VERSION,
    configured: models.length > 0,
    // The app's own refusal first, then the share of today's calls speech may not use.
    limit: !decision.allowed ? { allowed: false, code: decision.code }
      : speechBudgetReserved(limits, usageSnapshot) ? { allowed: false, code: "speech_budget_reserved" } : { allowed: true },
    models: models.map(({ model, voices }) => ({ model, voices })),
    route: {
      model: routed.model,
      configured: routedProvider !== null && providerCredentials(routedProvider, stored) !== null,
      voices: speechVoices(routed.model),
    },
  };
  return NextResponse.json(status, { headers: { "cache-control": "no-store" } });
}
