import { ARCTIC_GONE } from "./mcp-gone";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { RefusalCode } from "@codefox/shared/contracts/mcp-events-client.ts";
import {
  handleToolRequest as handleSharedToolRequest,
  type McpAuditCall as SharedMcpAuditCall,
  type ToolResponse,
  type McpToolHandler as SharedMcpToolHandler,
  type McpToolset as SharedMcpToolset,
} from "@codefox/shared/mcp/server.ts";

/**
 * The handling is `@codefox/shared/mcp/server.ts`'s. The options here keep answers as Arctic's clients already
 * know them: `confirm` is added by tools/list, and a thrown error answers `Tool <name> failed: <message>`.
 * Pure: tools are injected, so this needs no database.
 */

export { type McpToolResult } from "@codefox/shared/mcp/server.ts";

export const MCP_SERVER_INFO = {
  name: "arctic",
  title: "Meetings, notes & transcripts",
  version: "1.0.0",
};

/** The event schema's ceiling for bytesIn and bytesOut. */
const MAX_BYTE_COUNT = 10_000_000;

export type McpToolHandler = SharedMcpToolHandler<McpAuthCtx>;
export type McpToolset = SharedMcpToolset<McpAuthCtx>;
export type McpAuditCall = SharedMcpAuditCall<McpAuthCtx>;

/** A Postgres query, which the shared hook awaits. */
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
 * These destroy something only with one flag set, and ask for the confirm echo exactly then: `enhance_meeting`
 * with `force=true` replaces a summary, `create_meeting_link` with `rotate=true` kills the old URL. Every
 * other destructive tool always asks.
 */
const CONFIRM_ONLY_WITH: Record<string, string> = {
  enhance_meeting: "force",
  create_meeting_link: "rotate",
};

/** The shared default (repeat `confirm.arg`), except for the flag-gated tools above. */
export function confirmValue(
  def: { name: string; confirm?: { arg: string }; annotations?: { destructiveHint?: boolean } },
  args: Record<string, unknown>
): string | null {
  if (!def.confirm || def.annotations?.destructiveHint !== true) return null;
  const flag = CONFIRM_ONLY_WITH[def.name];
  if (flag && args[flag] !== true) return null;
  return String(args[def.confirm.arg] ?? "");
}

export function handleToolRequest(
  body: unknown,
  ctx: McpAuthCtx,
  tools: McpToolset,
  hooks: McpDispatchHooks = {}
): Promise<ToolResponse> {
  const { checkRefusal } = hooks;
  return handleSharedToolRequest(body, ctx, tools, {
    serverInfo: MCP_SERVER_INFO,
    advertiseConfirm: true,
    exposeThrownMessage: true,
    confirmValue,
    maxByteCount: MAX_BYTE_COUNT,
    gone: ARCTIC_GONE,
    hooks: {
      audit: hooks.audit,
      maintenance: hooks.maintenance,
      checkRefusal: checkRefusal && (async (input) => checkRefusal(input)),
    },
  });
}
