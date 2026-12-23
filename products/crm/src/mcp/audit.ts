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
 * An audit failure never bubbles out of the tool handler: a dropped audit row is better than a broken tool
 * call.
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
        // Fail CLOSED for the money and telephony tools: without the ceiling we can't prove this call is under
        // budget. Every other tool fails OPEN, or an unreachable audit table takes every read down.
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
        // snake_case, never free text: the rail carries shape, not payloads.
        errorCode: safeErrorCode(error),
        bytesIn: JSON.stringify(args ?? null).length,
        bytesOut: 0,
        startedAt: iso(startedAt),
        finishedAt: iso(finishedAt),
      });
    },
    record({ tool, status, errorCode, bytesIn, bytesOut, startedAt, finishedAt }) {
      return enqueue({
        v: 1,
        app: "fennec",
        requestId: newId("mcr"),
        keyRef: caller.keyId,
        identityRef: caller.userId,
        tool,
        status,
        errorCode,
        bytesIn,
        bytesOut,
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
        // Refusal codes are already snake_case: pass straight through.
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
