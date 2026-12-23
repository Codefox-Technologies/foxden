import {
  handleToolRequest as handleSharedToolRequest,
  type McpDispatchHooks as SharedMcpDispatchHooks,
  type ToolResponse,
  type McpToolset as SharedMcpToolset,
} from "@codefox/shared/mcp/server.ts";
import type { ApiKeyRow } from "@/lib/api/keys";
import { CORSAC_GONE } from "./gone";

export { type McpToolResult } from "@codefox/shared/mcp/server.ts";

const MCP_SERVER_INFO = {
  name: "corsac-sign",
  title: "Corsac Sign: e-signatures & evidence",
  version: "1.0.0",
};

export type McpToolset = SharedMcpToolset<ApiKeyRow>;
type McpDispatchHooks = SharedMcpDispatchHooks<ApiKeyRow>;

export function handleToolRequest(
  body: unknown,
  ctx: ApiKeyRow,
  tools: McpToolset,
  hooks: McpDispatchHooks = {},
): Promise<ToolResponse> {
  return handleSharedToolRequest(body, ctx, tools, { serverInfo: MCP_SERVER_INFO, hooks, gone: CORSAC_GONE });
}
