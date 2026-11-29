import { createMcpAuditRail, createMcpDispatchHooks } from "@codefox/shared/mcp/audit-rail.ts";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { mcpCallOut, mcpDirectiveCursor, mcpDisabledIdentities, mcpDisabledKeys, mcpDisabledTools, mcpToolCallLimits } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { McpCtx } from "./define";

/**
 * Cape's producer half of the fleet-wide MCP audit rail (storage: 0085), wired exactly as Corsac and Pampas wire theirs:
 * every call is an outbox row Codefox Admin collects, and Admin's directives are read before a tool runs. Inert until
 * CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET are both set — the pair Cape's access feed already uses.
 * `keyRef` is the key's id, `identityRef` its owner's user id.
 */
export const mcpAuditRail = createMcpAuditRail<DbOrTx>({
  app: "cape",
  db,
  tables: { callOut: mcpCallOut, directiveCursor: mcpDirectiveCursor, disabledKeys: mcpDisabledKeys, disabledIdentities: mcpDisabledIdentities,
    disabledTools: mcpDisabledTools, toolCallLimits: mcpToolCallLimits },
  config: () => {
    const e = env();
    return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
  },
  newOutboxId: () => newId("mco"),
});

export const capeMcpHooks = createMcpDispatchHooks(mcpAuditRail, {
  requestIdPrefix: "cap",
  refs: (ctx: McpCtx) => ({ keyRef: ctx.key.id, identityRef: ctx.user.id }),
});
