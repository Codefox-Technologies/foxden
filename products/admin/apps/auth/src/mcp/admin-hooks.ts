import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client.ts";
import { MCP_EVENT_VERSION } from "@codefox/shared/contracts/mcp-events.ts";
import { db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import type { McpCaller } from "@/modules/mcp-keys/service";
import { readAdminDirectiveState, recordAdminMcpCall } from "@/modules/mcp-events/service";
import type { McpHandleOptions } from "./protocol";

/**
 * The gateway serves these tools in-process through the same directive check, channel audit row and call event
 * as every other call. `keyId` is whichever key the caller presented, so the log says which connection made
 * the change. `requestId` is the gateway's, so a scheduled run's row carries `<run id>:<n>`.
 */
export function adminMcpHooks(caller: McpCaller, requestId: () => string): McpHandleOptions {
  return {
    // Reads and writes alike. A directive read that fails is a REFUSAL: a parked key must not get through because
    // the tables were unreadable.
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
    // Services write their own audit row naming the actor; this one names the *route*, so an audit reader sees
    // which key made the change.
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
    // Best-effort: a failed event write must never fail the tool response.
    onCallCompleted: async (completion) => {
      // A call refused for want of a confirm echo never reaches onWrite, so it is recorded here: an unconfirmed
      // attempt is what an audit reader wants to see.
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
        requestId: requestId(),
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
 * The arguments are model-supplied free text and every console admin reads this row. Clamp it, and never log a
 * value under a key that names a credential.
 */
function redact(args: Record<string, unknown>): Record<string, unknown> {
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
