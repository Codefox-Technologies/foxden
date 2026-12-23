import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { centralStaffGovernance, config } from "@/lib/config";

export const { accessFeedConfigured, enforcementMode, decideAccess, accessCursor, refreshAccessNow, liveGrants, removals } = productAccessFeed("communications", config, {
  memory: rememberedFold(async () => (await import("@/lib/db/client")).getSql()),
});

/**
 * Narrower than `centralStaffGovernance` on purpose. While the access feed is unpaired or in `shadow`, taking access
 * away in Admin ends nothing here, so Disable is the only way to remove a leaver and it stays.
 */
export function centralStatusGovernance(): { adminUrl: string } | null {
  const central = centralStaffGovernance();
  return central && accessFeedConfigured() && enforcementMode() === "enforce" ? central : null;
}
