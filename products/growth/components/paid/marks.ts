import type { AdAccountPlatform, AdAccountUse } from "@/lib/db/schema";
import type { AdChannel } from "@/components/moments/NetworkMarks";
import type { GrowthState } from "@/components/moments/StateMark";
import type { AccountView } from "@/lib/paid/accounts";

/** Client-safe. */
export const AD_CHANNEL: Readonly<Record<AdAccountPlatform, AdChannel>> = { google: "google_ads", meta: "meta_ads", linkedin: "linkedin_ads", microsoft: "microsoft_ads" };

export const USE_WORDS: Readonly<Record<AdAccountUse, string>> = { audiences: "Audiences", conversions: "Conversions", spend: "Spend" };

/** Ready is live, a connection about to end waits for a person, anything wrong failed. */
export function accountStateMark(state: AccountView["state"]): GrowthState {
  if (state === "ready") return "live";
  if (state === "exclusions_only") return "partly";
  if (state === "expiring") return "waiting";
  if (state === "removed") return "archived";
  return "failed";
}
