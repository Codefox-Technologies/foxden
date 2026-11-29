import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { centralStaffGovernance, config } from "@/lib/config";

/**
 * Culpeo's consumer of the Codefox Auth access-change feed: the poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Culpeo's is which env it reads. Keyed on Culpeo's own `users.id`.
 */
export const { accessFeedConfigured, enforcementMode, decideAccess, accessCursor, refreshAccessNow, liveGrants } = productAccessFeed("communications", config);

/**
 * Codefox Admin as the one place a person is switched off and on, or null while that stays here.
 *
 * Narrower than `centralStaffGovernance` on purpose. `STAFF_MANAGED_BY=admin` needs only the issuer, so a box can
 * hand its roles to Admin while the access feed is unpaired or still in `shadow`, where taking access away in
 * Admin ends nothing here: a password account keeps signing in and a session runs out its eight hours. On that
 * box Disable is the only way to remove a leaver, so it stays. Once the feed is paired and enforcing, Admin's
 * switch reaches every session and gateway call this product issued, and a local one would be a second home for
 * the same setting.
 */
export function centralStatusGovernance(): { adminUrl: string } | null {
  const central = centralStaffGovernance();
  return central && accessFeedConfigured() && enforcementMode() === "enforce" ? central : null;
}
