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
 * `POST /api/llm/speak/status` — whether `/speak` would serve this app right
 * now, and with which model and voices, without making a speech request or a
 * usage row. Cape's admin screens read it to say, before an operator picks
 * "AI voice", whether one is available and if not why — no key here for the
 * routed model's vendor, or the app's limits reached — and to offer the
 * routed model's voices rather than a list of Cape's own.
 *
 * `route` is the model this app's `speak` tier routes to
 * (`audio-routing.ts`), whether its vendor's key is here, and its voices with
 * their labels: what a v2 caller reads. `models` and `configured` stay as v1
 * callers read them. Both versions get the same, additive answer.
 *
 * Signed like every gateway route (the body is `{ v }`), so an unauthenticated
 * caller learns nothing about this deployment's keys.
 */
export const dynamic = "force-dynamic";

const STATUS_PATH = "/api/llm/speak/status";
const PROVIDER_HEADERS = ["x-api-key", "authorization"] as const;
const LEGACY_VERSION = 1;

export async function POST(request: Request) {
  const auth = await authenticateGatewayRequest(request, { path: STATUS_PATH, forbiddenHeaders: PROVIDER_HEADERS });
  if (!auth.ok) return auth.response;
  const { app, json, refuse } = auth;
  const v = typeof json === "object" && json !== null ? (json as { v?: unknown }).v : undefined;
  if (v !== AI_SPEAK_CONTRACT_VERSION && v !== LEGACY_VERSION) {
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
    v: v === LEGACY_VERSION ? LEGACY_VERSION : AI_SPEAK_CONTRACT_VERSION,
    configured: models.length > 0,
    // The app's own refusal first; then the share of today's calls speech may not use (`speech.ts`).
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
