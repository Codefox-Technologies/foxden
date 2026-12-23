import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

/** Keyed on Corsac's own `users.id`, which the session carries. */
export const {
  accessFeedConfigured,
  enforcementMode,
  decideAccess,
  accessCursor,
  refreshAccessNow,
  liveGrants,
  removals,
  reportLink,
} = productAccessFeed("corsac", env, { memory: rememberedFold(async () => (await import("@/lib/db/client")).sql) });
