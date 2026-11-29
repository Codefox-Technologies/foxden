import { newId } from "@/common/ids";
import { db } from "@/db/client";
import {
  DEFAULT_TOOL_LIMITS,
  enqueueMcpCall,
  readDirectiveState,
} from "@/modules/mcp-directives/service";
import { shouldRefuseMcpCall } from "@codefox/shared/contracts/mcp-events-client";
import type { McpCallEvent } from "@codefox/shared/contracts/mcp-events";
import type { AuditContext } from "./server";

/**
 * Build one request's audit context. Runs inside the MCP handler wrapper, so
 * `before` is the directive check, `succeed`/`fail`/`refuse` each write one
 * outbox row. Everything runs on the shared `db` handle — the pool is bounded
 * upstream, and an audit failure never bubbles out of the tool handler (a
 * dropped audit row is worse than a broken tool call).
 *
 * Its own module so the CRM Copilot can build one too (`modules/copilot/tools.ts`):
 * its calls go on the rail as the person, under the key "copilot", so the rail
 * says which of a person's calls the copilot made, and an admin who disables
 * that key stops the copilot's tools fleet-wide.
 */
export function buildAuditContext(caller: { userId: string; role: string; keyId: string }): AuditContext {
  const iso = (d: Date) => d.toISOString();
  const enqueue = (event: McpCallEvent): Promise<void> =>
    enqueueMcpCall(db, event)
      .then(() => undefined)
      .catch((err) => {
        console.error("[mcp-audit] outbox enqueue failed:", err);
      });
  return {
    async before(tool) {
      try {
        const state = await readDirectiveState(db, {
          keyRef: caller.keyId,
          identityRef: caller.userId,
          tool,
        });
        const refusal = shouldRefuseMcpCall(state);
        if (refusal.refuse) return { refuse: true, refusalCode: refusal.code };
        return { refuse: false };
      } catch (err) {
        console.error("[mcp-audit] directive read failed:", err);
        // Fail CLOSED for the money/telephony tools: if we can't read the spend
        // ceiling, we can't prove this call is under budget, so we must not run
        // it (a directive outage would otherwise become an uncapped credit /
        // phone-bill spend). Every other tool fails OPEN — refusing all reads
        // because the audit table is unreachable would turn a monitoring blip
        // into a whole-product outage. The outbox row still records the call.
        if (Object.hasOwn(DEFAULT_TOOL_LIMITS, tool)) {
          return { refuse: true, refusalCode: "directive_unavailable" };
        }
        return { refuse: false };
      }
    },
    succeed(tool, args, result, startedAt) {
      const finishedAt = new Date();
      return enqueue({
        v: 1,
        app: "fennec",
        requestId: newId("mcr"),
        keyRef: caller.keyId,
        identityRef: caller.userId,
        tool,
        status: "succeeded",
        errorCode: null,
        bytesIn: JSON.stringify(args ?? null).length,
        bytesOut: JSON.stringify(result ?? null).length,
        startedAt: iso(startedAt),
        finishedAt: iso(finishedAt),
      });
    },
    fail(tool, args, error, startedAt) {
      const finishedAt = new Date();
      return enqueue({
        v: 1,
        app: "fennec",
        requestId: newId("mcr"),
        keyRef: caller.keyId,
        identityRef: caller.userId,
        tool,
        status: "failed",
        // safeErrorCode-shaped snake_case — never free text. The rail carries
        // shape, not payloads; the message stays local.
        errorCode: safeErrorCode(error),
        bytesIn: JSON.stringify(args ?? null).length,
        bytesOut: 0,
        startedAt: iso(startedAt),
        finishedAt: iso(finishedAt),
      });
    },
    refuse(tool, args, refusalCode, startedAt) {
      const finishedAt = new Date();
      return enqueue({
        v: 1,
        app: "fennec",
        requestId: newId("mcr"),
        keyRef: caller.keyId,
        identityRef: caller.userId,
        tool,
        status: "refused",
        // Refusal codes ({key,identity,tool}_disabled | tool_call_limit_exceeded)
        // are already snake_case — pass straight through.
        errorCode: refusalCode,
        bytesIn: JSON.stringify(args ?? null).length,
        bytesOut: 0,
        startedAt: iso(startedAt),
        finishedAt: iso(finishedAt),
      });
    },
  };
}

function safeErrorCode(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const code = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 63);
  if (!code || !/^[a-z]/.test(code)) return "handler_error";
  return code;
}
