import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/lib/config/env";

export const {
  accessFeedConfigured,
  enforcementMode,
  decideAccess,
  accessCursor,
  refreshAccessNow,
  liveGrants,
  removals,
} = productAccessFeed("cape", env, { memory: rememberedFold(async () => (await import("@/lib/db/client")).sql) });
