import { randomUUID } from "node:crypto";
import { createMcpAuditRail, createMcpDispatchHooks, type McpAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import type { McpDispatchHooks } from "@codefox/shared/mcp/server.ts";
import type { KeyActor } from "@/lib/auth/types";
import { config } from "@/lib/config";
import { getDatabase, type Database } from "@/lib/db/client";
import {
  mcpCallOut,
  mcpDirectiveCursor,
  mcpDisabledIdentities,
  mcpDisabledKeys,
  mcpDisabledTools,
  mcpToolCallLimits,
} from "@/lib/db/schema";

/**
 * Culpeo's producer half of the suite's MCP audit rail (storage: migration 0031, `lib/db/mcp-audit-schema.ts`).
 * Everything below the wiring is `@codefox/shared/mcp/audit-rail.ts`: the outbox, the cursor, the directive fold
 * and the refusal read before a tool runs. Inert until both halves of the Admin link are set, the same pair the
 * access feed reads (`CODEFOX_AUTH_ORIGIN`, or `CODEFOX_APEX`, plus `CODEFOX_AUTH_FEED_SECRET`).
 *
 * `keyRef` is the key's `read_keys.id` (or `codefox_gateway` for the suite token, so a console `key.disable` on it
 * parks the gateway on this box alone); `identityRef` is the Culpeo user the call runs as.
 */
let rail: McpAuditRail<Database> | undefined;
let hooks: McpDispatchHooks<KeyActor> | undefined;

/** The rail, made on first use so that importing this module opens no pool (`next build` has no database). */
export function mcpAuditRail(): McpAuditRail<Database> {
  return (rail ??= createMcpAuditRail<Database>({
    app: "communications",
    db: getDatabase(),
    tables: {
      callOut: mcpCallOut,
      directiveCursor: mcpDirectiveCursor,
      disabledKeys: mcpDisabledKeys,
      disabledIdentities: mcpDisabledIdentities,
      disabledTools: mcpDisabledTools,
      toolCallLimits: mcpToolCallLimits,
    },
    config: () => {
      const c = config();
      return c.CODEFOX_AUTH_ORIGIN && c.CODEFOX_AUTH_FEED_SECRET
        ? { origin: c.CODEFOX_AUTH_ORIGIN, secret: c.CODEFOX_AUTH_FEED_SECRET }
        : null;
    },
    newOutboxId: () => `mco_${randomUUID()}`,
  }));
}

/** What `/api/mcp` passes to the dispatcher. */
export function culpeoMcpHooks(): McpDispatchHooks<KeyActor> {
  return (hooks ??= createMcpDispatchHooks(mcpAuditRail(), {
    requestIdPrefix: "cul",
    refs: (actor: KeyActor) => ({ keyRef: actor.keyId, identityRef: actor.id }),
  }));
}
