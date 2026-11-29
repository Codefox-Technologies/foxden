import { recallToolset } from "@/lib/mcp-tools";
import type { McpAuthCtx } from "@/lib/mcp-suite-token";
import type { McpToolResult } from "@/lib/mcp-server";

/**
 * Call one Arctic MCP tool directly, by name — the handler alone, without the
 * protocol core (no confirm gate, no audit). Tests that need the gate go
 * through `handleMcpMessage`; the HTTP route always does.
 *
 * Import it dynamically, after `createTestDatabase()`, like the toolset itself:
 * importing the tools opens the database.
 */
export async function callTool(
  ctx: McpAuthCtx,
  name: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const tool = recallToolset.find((t) => t.def.name === name);
  if (!tool) throw new Error(`no such tool: ${name}`);
  return tool.handler(ctx, args);
}
