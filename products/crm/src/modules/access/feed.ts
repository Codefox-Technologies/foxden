import { productAccessFeed } from "@codefox/shared/contracts/feed-runtime.ts";
import { env } from "@/config/env";

/**
 * Fennec's consumer of the Codefox Auth access-change feed: what makes the console's revoke button do something to
 * Fennec, since Codefox Auth is never on this app's request path. The poller, fold, decision and mode rule are the
 * shared `productAccessFeed`; what is Fennec's is which env it reads. Keyed on Fennec's own `users.id`. Also loaded
 * by the standalone MCP process, so no `server-only` marker here.
 *
 * `grantedRoles` is advisory, never a permission check: `users.role` is the only thing `requireAdmin` and the
 * service guards read. It is shown beside Fennec's own role on Settings → People.
 */
export const {
  decideAccess,
  grantedRoles,
  liveGrants,
  accessCursor,
  enforcementMode,
  refreshAccessNow,
  reportLink,
} = productAccessFeed("fennec", () => env()); // read late: a test may mock `@/config/env` without `env`
