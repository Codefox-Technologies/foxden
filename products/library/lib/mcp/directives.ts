import { createMcpAuditRail, createMcpDispatchHooks, type McpAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import type { McpDispatchHooks } from "@codefox/shared/mcp/server.ts";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { mcpCallOut, mcpDirectiveCursor, mcpDisabledIdentities, mcpDisabledKeys, mcpDisabledTools, mcpToolCallLimits } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { McpCtx } from "./auth";

/**
 * Library's producer half of the suite's MCP audit rail (storage: migration 0007,
 * `lib/db/schema/mcp-audit.ts`). Everything below the wiring is `@codefox/shared/mcp/audit-rail.ts`:
 * the outbox, the cursor, the directive fold and the refusal read before a tool runs. Inert until both
 * halves of the Admin link are set, the same pair the access feed reads.
 *
 * `keyRef` is the key's row id (or `codefox_gateway` for the suite token, so a console `key.disable`
 * on it parks the gateway on this box alone); `identityRef` is the Library user the call runs as.
 */
let rail: McpAuditRail<Db> | undefined;
let hooks: McpDispatchHooks<McpCtx> | undefined;

/** The rail, made on first use so that importing this module opens no pool (`next build` has no database). */
export function mcpAuditRail(): McpAuditRail<Db> {
  return (rail ??= createMcpAuditRail<Db>({
    app: "library",
    db: getDb(),
    tables: {
      callOut: mcpCallOut,
      directiveCursor: mcpDirectiveCursor,
      disabledKeys: mcpDisabledKeys,
      disabledIdentities: mcpDisabledIdentities,
      disabledTools: mcpDisabledTools,
      toolCallLimits: mcpToolCallLimits,
    },
    config: () => {
      const e = env();
      return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
    },
    newOutboxId: () => newId("mco"),
  }));
}

/** What /api/mcp passes to the dispatcher. */
export function libraryMcpHooks(): McpDispatchHooks<McpCtx> {
  return (hooks ??= createMcpDispatchHooks(mcpAuditRail(), {
    requestIdPrefix: "lib",
    refs: (ctx: McpCtx) => ({ keyRef: ctx.keyRef, identityRef: ctx.user.id }),
  }));
}
