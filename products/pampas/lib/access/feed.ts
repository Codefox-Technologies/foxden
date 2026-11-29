import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

/**
 * Pampas's consumer of the Codefox Auth access-change feed: the poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Pampas's is which env it reads. Keyed on Pampas's own `users.id`.
 */
export const { accessFeedConfigured, enforcementMode, decideAccess, accessCursor, refreshAccessNow, liveGrants, reportLink } = productAccessFeed("pampas", env);
