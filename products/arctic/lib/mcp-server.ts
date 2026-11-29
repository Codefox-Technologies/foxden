import type { McpAuthCtx } from "./mcp-suite-token";
import type { RefusalCode } from "@codefox/shared/contracts/mcp-events-client.ts";
import {
  handleMcpMessage as handleSharedMcpMessage,
  type McpAuditCall as SharedMcpAuditCall,
  type McpRpcResponse,
  type McpToolHandler as SharedMcpToolHandler,
  type McpToolset as SharedMcpToolset,
} from "@codefox/shared/mcp/server.ts";

/**
 * MCP protocol core — the JSON-RPC surface behind POST /api/mcp.
 *
 * The protocol itself (envelope, error codes, confirm gate, refusal before
 * dispatch, audit sizing) lives in `@codefox/shared/mcp/server.ts`, shared
 * with Corsac and Pampas. What stays here is Arctic's identity (McpAuthCtx,
 * from the bearer token), its server info, and the four options that keep
 * Arctic's wire exactly what its clients have cached:
 *
 *  - `advertiseConfirm`: Arctic's tools leave `confirm` out of their schemas,
 *    and tools/list adds it (and never sends the gate itself).
 *  - `exposeThrownMessage`: a throwing handler answers `Tool <name> failed:
 *    <message>`, as it always has here.
 *  - `maxByteCount`: audit byte counts clamp at the event schema's 10 MB.
 *
 * Pure: no db, no fetch. Tools arrive injected from mcp-tools, which is what
 * keeps this file unit-testable without SQLite.
 */

export {
  LATEST_PROTOCOL_VERSION,
  type McpToolResult,
} from "@codefox/shared/mcp/server.ts";

export const MCP_SERVER_INFO = {
  name: "arctic",
  title: "Meetings, notes & transcripts",
  version: "1.0.0",
};

/** The event schema's ceiling for bytesIn / bytesOut. */
const MAX_BYTE_COUNT = 10_000_000;

export type McpToolHandler = SharedMcpToolHandler<McpAuthCtx>;
export type McpToolset = SharedMcpToolset<McpAuthCtx>;
export type McpAuditCall = SharedMcpAuditCall<McpAuthCtx>;

/** Arctic's directive read is a Postgres query; the shared hook awaits it. */
export type McpRefusalCheck = (input: {
  ctx: McpAuthCtx;
  tool: string;
}) => RefusalCode | null | Promise<RefusalCode | null>;
export type McpMaintenanceTrigger = () => Promise<void>;

export interface McpDispatchHooks {
  audit?: McpAuditCall;
  checkRefusal?: McpRefusalCheck;
  maintenance?: McpMaintenanceTrigger;
}

/**
 * Tools that destroy something only when one flag is set, and so ask for the
 * confirm echo exactly then: `enhance_meeting` with `force=true` (it replaces a
 * summary; a first summary replaces nothing) and `create_meeting_link` with
 * `rotate=true` (the old URL stops working; handing back or minting a first
 * link breaks nothing). Every other destructive tool always asks.
 */
const CONFIRM_ONLY_WITH: Record<string, string> = {
  enhance_meeting: "force",
  create_meeting_link: "rotate",
};

/**
 * The confirm echo, per call: the shared default (repeat `confirm.arg` for
 * every destructive tool) except the flag-gated tools above.
 */
export function confirmValue(
  def: { name: string; confirm?: { arg: string }; annotations?: { destructiveHint?: boolean } },
  args: Record<string, unknown>
): string | null {
  if (!def.confirm || def.annotations?.destructiveHint !== true) return null;
  const flag = CONFIRM_ONLY_WITH[def.name];
  if (flag && args[flag] !== true) return null;
  return String(args[def.confirm.arg] ?? "");
}

/**
 * Handle one decoded POST body. Returns the JSON-RPC response to send with
 * 200, or null when the message was a notification (HTTP 202, empty body).
 */
export function handleMcpMessage(
  body: unknown,
  ctx: McpAuthCtx,
  tools: McpToolset,
  hooks: McpDispatchHooks = {}
): Promise<McpRpcResponse | null> {
  const { checkRefusal } = hooks;
  return handleSharedMcpMessage(body, ctx, tools, {
    serverInfo: MCP_SERVER_INFO,
    advertiseConfirm: true,
    exposeThrownMessage: true,
    confirmValue,
    maxByteCount: MAX_BYTE_COUNT,
    hooks: {
      audit: hooks.audit,
      maintenance: hooks.maintenance,
      checkRefusal: checkRefusal && (async (input) => checkRefusal(input)),
    },
  });
}
