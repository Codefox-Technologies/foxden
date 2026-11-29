import "server-only";
import { createMcpAuditRail, createMcpDispatchHooks } from "@codefox/shared/mcp/audit-rail.ts";
import { env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import {
  mcpCallOut,
  mcpDirectiveCursor,
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { McpKeyCtx } from "./server";

/**
 * Pampas's producer half of the fleet-wide MCP audit rail (storage: migration
 * 0011, `lib/db/schema/mcp-audit.ts`).
 *
 * Everything below the wiring lives in `@codefox/shared/mcp/audit-rail.ts` —
 * the outbox, the cursor, the directive fold, the dispatch-path state read and
 * the single-flight maintenance pass. It used to be 359 lines here and the same
 * 359 lines in Corsac, differing only in the product's name inside comments.
 *
 * **`keyRef` is `api_keys.id`, `identityRef` is `api_keys.created_by`** — the
 * user the key resolves to, which is the same identity every tool already runs
 * as. Admin does not join on either; it only needs Pampas to be internally
 * consistent when it disables one.
 */
/**
 * The rail, wired to this product. Exported whole so the integration suite can
 * drive the halves the MCP route does not call — the directive fold, the
 * cursor, the raw state read — against a real Postgres; the route itself uses
 * the dispatch hooks below.
 */
export const mcpAuditRail = createMcpAuditRail<DbOrTx>({
  app: "pampas",
  db,
  tables: {
    callOut: mcpCallOut,
    directiveCursor: mcpDirectiveCursor,
    disabledKeys: mcpDisabledKeys,
    disabledIdentities: mcpDisabledIdentities,
    disabledTools: mcpDisabledTools,
    toolCallLimits: mcpToolCallLimits,
  },
  // Read per call: the rail is inert until an operator sets both, and setting
  // them plus a restart is all it should take.
  config: () => {
    const e = env();
    return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET
      ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET }
      : null;
  },
  newOutboxId: () => newId("mco"),
});

/** What the MCP route passes to `handleMcpMessage`. */
export const pampasMcpHooks = createMcpDispatchHooks(mcpAuditRail, {
  requestIdPrefix: "pam",
  refs: (ctx: McpKeyCtx) => ({ keyRef: ctx.key.id, identityRef: ctx.key.createdBy }),
});
