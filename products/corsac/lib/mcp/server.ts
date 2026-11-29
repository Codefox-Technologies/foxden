import {
  handleMcpMessage as handleSharedMcpMessage,
  type McpDispatchHooks as SharedMcpDispatchHooks,
  type McpRpcResponse,
  type McpToolset as SharedMcpToolset,
} from "@codefox/shared/mcp/server.ts";
import type { ApiKeyRow } from "@/lib/api/keys";

/**
 * MCP protocol core — the JSON-RPC surface behind POST /api/mcp.
 *
 * The protocol itself (envelope, error codes, refusal-before-dispatch, failure
 * text) lives in `@codefox/shared/mcp/server.ts`, shared with Pampas. What
 * stays here is Corsac's identity — the verified ApiKeyRow from the csk_
 * bearer token — and its server info. Tools arrive injected from tools.ts,
 * which is what keeps this file unit-testable and every data rule there.
 */

export { LATEST_PROTOCOL_VERSION, type McpToolResult } from "@codefox/shared/mcp/server.ts";

export const MCP_SERVER_INFO = {
  name: "corsac-sign",
  title: "Corsac Sign: e-signatures & evidence",
  version: "1.0.0",
};

export type McpToolset = SharedMcpToolset<ApiKeyRow>;
export type McpDispatchHooks = SharedMcpDispatchHooks<ApiKeyRow>;

/**
 * Handle one decoded POST body. Returns the JSON-RPC response to send with
 * 200, or null when the message was a notification (HTTP 202, empty body).
 */
export function handleMcpMessage(
  body: unknown,
  ctx: ApiKeyRow,
  tools: McpToolset,
  hooks: McpDispatchHooks = {},
): Promise<McpRpcResponse | null> {
  return handleSharedMcpMessage(body, ctx, tools, { serverInfo: MCP_SERVER_INFO, hooks });
}
