import { SUITE_GATEWAY_KEY_REF } from "@codefox/shared/mcp/suite-token.ts";
import { createMcpAuditRail, createMcpDispatchHooks, type McpAuditRail } from "@codefox/shared/mcp/audit-rail.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { McpDispatchHooks } from "@codefox/shared/mcp/server.ts";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { mcpCallOut, mcpDirectiveCursor, mcpDisabledIdentities, mcpDisabledKeys, mcpDisabledTools, mcpToolCallLimits } from "@/lib/db/schema/mcp-audit";
import { newId } from "@/lib/ids";
import type { WorkMcpCtx } from "./tools";

/**
 * `keyRef` is the credential's `api_key.id` (the suite gateway's calls: `SUITE_GATEWAY_KEY_REF`);
 * `identityRef` the principal the call ran as. Every call is written to the outbox whether or not Admin is
 * wired; posting it and polling Admin's directives wait for both the origin and the feed secret.
 */

/** Sechura's app id on the rail. */
export const SECHURA_APP: AppId = "sechura";

/** Null until both are set. Read per call. */
function railConfig(): { origin: string; secret: string } | null {
  const e = env();
  const origin = e.ADMIN_ORIGIN ?? e.CODEFOX_AUTH_ORIGIN;
  return origin && e.CODEFOX_AUTH_FEED_SECRET ? { origin, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
}

const g = globalThis as unknown as { __sechuraMcpRail?: McpAuditRail<Db>; __sechuraMcpHooks?: McpDispatchHooks<WorkMcpCtx> };

/** Built on first use, so importing it opens no pool. */
export function mcpAuditRail(): McpAuditRail<Db> {
  return (g.__sechuraMcpRail ??= createMcpAuditRail<Db>({
    app: SECHURA_APP,
    db: getDb(),
    tables: {
      callOut: mcpCallOut,
      directiveCursor: mcpDirectiveCursor,
      disabledKeys: mcpDisabledKeys,
      disabledIdentities: mcpDisabledIdentities,
      disabledTools: mcpDisabledTools,
      toolCallLimits: mcpToolCallLimits,
    },
    config: railConfig,
    newOutboxId: newId,
  }));
}

export function sechuraMcpHooks(): McpDispatchHooks<WorkMcpCtx> {
  return (g.__sechuraMcpHooks ??= createMcpDispatchHooks(mcpAuditRail(), {
    requestIdPrefix: "sec",
    refs: ({ actor }) => ({
      // The suite token has no api_key row and is named as the gateway; anything else credential-less by its
      // channel and person.
      keyRef: actor.credentialId ?? (actor.channel === "suite" ? SUITE_GATEWAY_KEY_REF : `${actor.channel}:${actor.principal.id}`),
      identityRef: actor.principal.id,
    }),
  }));
}
