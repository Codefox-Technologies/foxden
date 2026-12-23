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
  defaultRouting,
  resolveRouting,
  type GatewayTier,
  type RoutingPolicyRow,
} from "@/modules/llm/policy";
import { isRetiredImageModel, providerForModel } from "@/modules/llm/pricing";
import { APP_AI_TIERS } from "@/modules/llm/readiness";
import type { ProviderId } from "@/modules/llm/providers";
import { consoleAppIds } from "@/lib/console-apps";

type ChatTier = Parameters<typeof defaultRouting>[1];

const GATEWAY_TIERS: readonly GatewayTier[] = ["fast", "best", "realtime", ...AUDIO_TIERS];

type TierKind = "chat" | "audio";

function tierKind(tier: GatewayTier): TierKind {
  return isAudioTier(tier) ? "audio" : "chat";
}

export function parseUsageApp(segment: string): AppId | null {
  return (consoleAppIds() as readonly string[]).includes(segment) ? (segment as AppId) : null;
}

export interface TierRow {
  tier: GatewayTier;
  kind: TierKind;
  /** The model the next call is served by: the override when there is one, the built-in fallback otherwise. */
  model: string;
  /** Chat tiers only; an audio model has no output ceiling. */
  maxOutputTokens: number | null;
  overridden: boolean;
  fallbackModel: string;
  provider: ProviderId | null;
  keySet: boolean;
  /** The model a stored row names that its vendor retired (gpt-image-1): the tier draws with `model`, the default, instead. */
  retired: string | null;
}

/**
 * `overridden` means a stored row is what resolved: a stored row the resolver ignored reads as the fallback it
 * is.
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
    retired: stored !== undefined && stored.model !== resolved.model && isRetiredImageModel(stored.model) ? stored.model : null,
  };
}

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
        : await resolveRouting(db, app, tier as ChatTier);
      const stored = policy.find((row) => row.app === app && row.tier === tier);
      return describeTier({ app, tier, resolved, stored, configured });
    }),
  );
}
