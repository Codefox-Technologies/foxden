import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { DbOrTx } from "@/db/client";
import {
  AUDIO_TIERS,
  audioModelProvider,
  defaultAudioRouting,
  isAudioTier,
  resolveAudioRouting,
  type AudioTier,
} from "@/modules/llm/audio-routing";
import {
  defaultClassifyRouting,
  defaultRouting,
  resolveClassifyRouting,
  resolveRouting,
  type GatewayTier,
  type RoutingPolicyRow,
} from "@/modules/llm/policy";
import { providerForModel } from "@/modules/llm/pricing";
import { APP_AI_TIERS } from "@/modules/llm/readiness";
import type { ProviderId } from "@/modules/llm/providers";
import { CONSOLE_APP_IDS } from "@/lib/console-apps";

/**
 * What `/usage/[app]` needs to show every tier of one product in force, as
 * plain data: the page and its tests both read it, and nothing here renders.
 */

type ChatTier = Parameters<typeof defaultRouting>[1];

/** Every tier the gateway routes, in the order the page lists them. */
export const GATEWAY_TIERS: readonly GatewayTier[] = ["fast", "best", "realtime", "decide", ...AUDIO_TIERS];

/** Which kind of model a tier takes, which decides the list its select offers. */
export type TierKind = "chat" | "classify" | "audio";

export function tierKind(tier: GatewayTier): TierKind {
  return isAudioTier(tier) ? "audio" : tier === "decide" ? "classify" : "chat";
}

/** The `[app]` segment as an app id, or `null` for anything else (the page then 404s). */
export function parseUsageApp(segment: string): AppId | null {
  return (CONSOLE_APP_IDS as readonly string[]).includes(segment) ? (segment as AppId) : null;
}

export interface TierRow {
  tier: GatewayTier;
  kind: TierKind;
  /** The model the next call is served by: the override when there is one, the built-in fallback otherwise. */
  model: string;
  /** Chat tiers only; an audio model has no output ceiling and `decide` returns probabilities. */
  maxOutputTokens: number | null;
  overridden: boolean;
  fallbackModel: string;
  provider: ProviderId | null;
  keySet: boolean;
}

/**
 * One tier's row. `overridden` is "a stored row is what resolved", so a stored
 * row the resolver ignored (a model that crossed sides, written by hand)
 * reads as the fallback it really is.
 */
export function describeTier(input: {
  app: AppId;
  tier: GatewayTier;
  resolved: { model: string; maxOutputTokens?: number };
  stored: Pick<RoutingPolicyRow, "model"> | undefined;
  configured: readonly string[];
}): TierRow {
  const { app, tier, resolved, stored, configured } = input;
  const kind = tierKind(tier);
  const fallbackModel = isAudioTier(tier)
    ? defaultAudioRouting(app, tier).model
    : tier === "decide"
      ? defaultClassifyRouting(app, tier).model
      : defaultRouting(app, tier as ChatTier).model;
  const provider = isAudioTier(tier) ? audioModelProvider(tier, resolved.model) : providerForModel(resolved.model);
  return {
    tier,
    kind,
    model: resolved.model,
    maxOutputTokens: kind === "chat" ? (resolved.maxOutputTokens ?? null) : null,
    overridden: stored !== undefined && stored.model === resolved.model,
    fallbackModel,
    provider,
    keySet: provider !== null && configured.includes(provider),
  };
}

/** Only the tiers this product uses, resolved the way the gateway resolves them. */
export async function loadTierRows(
  db: DbOrTx,
  app: AppId,
  policy: readonly RoutingPolicyRow[],
  configured: readonly string[],
): Promise<TierRow[]> {
  return Promise.all(
    GATEWAY_TIERS.filter((tier) => APP_AI_TIERS[app].some((use) => use.tier === tier)).map(async (tier) => {
      const resolved = isAudioTier(tier)
        ? await resolveAudioRouting(db, app, tier as AudioTier)
        : tier === "decide"
          ? await resolveClassifyRouting(db, app, tier)
          : await resolveRouting(db, app, tier as ChatTier);
      const stored = policy.find((row) => row.app === app && row.tier === tier);
      return describeTier({ app, tier, resolved, stored, configured });
    }),
  );
}
