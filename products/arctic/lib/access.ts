import "server-only";
import { productAccessFeed, type ProductFeedEnv } from "@codefox/shared/contracts/feed-runtime.ts";

/**
 * Arctic's consumer of the Codefox Auth access-change feed: the poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Arctic's is that it reads `process.env` directly (it has no env schema).
 * Keyed on Arctic's own user id, which the session carries.
 */
export const {
  accessFeedConfigured,
  enforcementMode,
  decideAccess,
  accessCursor,
  refreshAccessNow,
  liveGrants,
  reportLink: reportIdentityLink,
} = productAccessFeed("recall", () => process.env as ProductFeedEnv);
