import { productAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema/mcp-audit";
import { newId } from "@/lib/ids";
import type { McpCtx } from "./suite-auth";

/**
 * Posting the outbox to Admin, and Admin's directives, wait for both halves of the Admin link, the same pair the
 * access feed reads. `keyRef` is the gateway's (`foxden_gateway`), `identityRef` the Growth user the call acts as.
 */
const wired = productAuditRail<Db, McpCtx>({
  app: "growth",
  db: getDb,
  schema,
  env,
  newOutboxId: () => newId("mco"),
  requestIdPrefix: "gro",
  refs: (ctx) => ({ keyRef: ctx.keyRef, identityRef: ctx.user.id }),
});

export const mcpAuditRail = wired.rail;

export const growthMcpHooks = wired.hooks;
