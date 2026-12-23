import { rememberedFold } from "@codefox/shared/contracts/access-fold.ts";
import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/config/env";

/**
 * No `server-only` marker: plain Node processes load this too. `grantedRoles` is advisory, never a
 * permission check: `users.role` is the only thing `requireAdmin` and the service guards read.
 */
export const {
  decideAccess,
  grantedRoles,
  liveGrants,
  removals,
  accessCursor,
  enforcementMode,
  refreshAccessNow,
  reportLink,
} = productAccessFeed("fennec", () => env(), { memory: rememberedFold(async () => (await import("@/db/client")).sql) }); // read late: a test may mock `@/config/env` without `env`
