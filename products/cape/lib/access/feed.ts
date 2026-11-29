import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

/**
 * Cape's consumer of the Codefox Auth access-change feed: the poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Cape's is which env it reads. Keyed on Cape's own `users.id`, which the
 * session carries.
 */
export const {
  accessFeedConfigured,
  enforcementMode,
  decideAccess,
  accessCursor,
  refreshAccessNow,
  liveGrants,
} = productAccessFeed("cape", env);
