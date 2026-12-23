import {
  handleToolRequest,
  type McpDispatchHooks,
  type McpServerOptions,
  type McpToolDef,
  type McpToolset,
  type ToolResponse,
} from "@codefox/shared/mcp/server.ts";
import { HEAD } from "@/lib/brand/head";
import { CORE_GUIDE, CORE_TITLE } from "./guide/core";
import { AREA_GUIDES, guideIndex } from "./guide";
import type { McpCtx } from "./suite-auth";

/** The tool core is `@codefox/shared/mcp/server.ts`; the identity its tools run as is `./suite-auth.ts`. */

const TITLES = [CORE_TITLE, ...Object.values(AREA_GUIDES).map((g) => g.title)];

export const MCP_SERVER_INFO = {
  name: "growth",
  title: `${HEAD.name}: ${TITLES.filter(Boolean).join("; ")}`,
  version: "1.0.0",
};

/**
 * Prepended to every conversation that connects, and a client keeps only its first 4,096 characters: the core at most
 * 2,400, each area's line 100, the whole 4,000.
 */
export const MCP_INSTRUCTIONS = [CORE_GUIDE, guideIndex()].filter(Boolean).join("\n");

export function handleMcpMessage(
  body: unknown,
  ctx: McpCtx,
  tools: McpToolset<McpCtx>,
  hooks: McpDispatchHooks<McpCtx> = {},
  files: Pick<McpServerOptions<McpCtx, McpToolDef>, "folders" | "gone"> = {},
): Promise<ToolResponse> {
  return handleToolRequest(body, ctx, tools, {
    serverInfo: MCP_SERVER_INFO,
    instructions: MCP_INSTRUCTIONS,
    hooks,
    ...files,
  });
}
