import { randomUUID } from "node:crypto";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client.ts";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import type { McpCaller } from "@/modules/mcp-keys/service";
import { readAdminDirectiveState, recordAdminMcpCall } from "@/modules/mcp-events/service";
import type { McpHandleOptions } from "./protocol";

/**
 * The console tools' enforcement and logging hooks, for one caller — moved
 * verbatim out of `POST /api/mcp` so the `codefox` suite gateway, which serves
 * these same tools in-process to a `management` holder, runs them through the
 * same directive check, channel audit row and fleet call event. `keyId` is
 * whichever key the caller presented (`cfa_` here, `cfs_` through the gateway),
 * so the log still says which connection made the change.
 */
export function adminMcpHooks(caller: McpCaller): McpHandleOptions {
  return {
    // Fleet-wide directive enforcement. Runs for reads and writes alike — a
    // parked key or a disabled tool should be refused before the handler is
    // even reached. A directive read that fails is a REFUSAL: this service
    // decides who is an administrator, and a parked key must not get through
    // because the directive tables were unreadable for a moment.
    onEnforce: async (tool, _args) => {
      let state: Awaited<ReturnType<typeof readAdminDirectiveState>>;
      try {
        state = await readAdminDirectiveState(db, {
          keyRef: caller.keyId,
          identityRef: caller.identityId,
          tool: tool.def.name,
        });
      } catch {
        return "directive_unavailable";
      }
      const decision = shouldRefuseMcpCall(state);
      return decision.refuse ? decision.code : null;
    },
    // The channel log. Services write their own audit rows naming the actor;
    // this one names the *route* — the difference between "Dana revoked
    // Fennec" and "Dana's laptop key revoked Fennec through Claude", which
    // is the first question anybody asks about an unexpected change.
    onWrite: async (tool, args) => {
      await writeAudit(db, {
        actorIdentityId: caller.identityId,
        action: "mcp.tool_invoked",
        entityType: "mcp_key",
        entityId: caller.keyId,
        after: { tool: tool.def.name, args: redact(args) },
      }).catch(() => {});
      return null;
    },
    // Every tool call — succeeded, failed, refused — lands in the fleet-wide
    // events table. Best-effort by construction: a failed event write must
    // never fail the tool response, so the callback swallows its own errors.
    onCallCompleted: async (completion) => {
      // A destructive call refused for want of a confirm echo never reaches
      // onWrite, so the channel log records it here — an unconfirmed attempt
      // to revoke something is exactly what an audit reader wants to see.
      if (completion.errorCode === "confirmation_required") {
        await writeAudit(db, {
          actorIdentityId: caller.identityId,
          action: "mcp.tool_invoked",
          entityType: "mcp_key",
          entityId: caller.keyId,
          after: {
            tool: completion.tool.def.name,
            args: redact(completion.args),
            errorCode: completion.errorCode,
          },
        }).catch(() => {});
      }
      await recordAdminMcpCall(db, {
        v: MCP_EVENT_VERSION,
        app: "management",
        requestId: randomUUID(),
        keyRef: caller.keyId,
        identityRef: caller.identityId,
        tool: completion.tool.def.name,
        status: completion.status,
        errorCode: completion.errorCode,
        startedAt: completion.startedAt,
        finishedAt: completion.finishedAt,
        bytesIn: completion.bytesIn,
        bytesOut: completion.bytesOut,
      }).catch(() => {});
    },
  };
}

/**
 * Arguments are logged so an unexpected change can be traced to the call that
 * made it — but an argument bag is model-supplied free text, and this row is
 * read by every console admin for years. Clamp it, and never log a value under
 * a key that names a credential.
 */
export function redact(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (/token|secret|key|password/i.test(key)) {
      out[key] = "[redacted]";
      continue;
    }
    out[key] =
      typeof value === "string" && value.length > 200 ? `${value.slice(0, 200)}…` : value;
  }
  return out;
}
