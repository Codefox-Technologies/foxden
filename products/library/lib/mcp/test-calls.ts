import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { randomId } from "@codefox/shared/ids/index.ts";
import type { McpCtx } from "./auth";
import { OUTPUT_SCHEMAS } from "./output-schemas";
import { handleMcpMessage } from "./server";
import { libraryToolset } from "./tools";

/**
 * For the MCP tools' integration tests: a caller as the transport resolves one, and a tool call's answer, held to the
 * tool's output schema (lib/mcp/output-schemas.ts) so a schema cannot drift from what the tool answers.
 */

export interface Caller {
  id: string;
  organisationId: string;
  role?: "admin" | "member";
  kind?: "person" | "agent";
  name?: string;
}

export const ctxOf = (p: Caller, sessionId = `mcs_${randomId(16).replace(/[^0-9A-Za-z]/g, "x")}`): McpCtx => ({
  user: { id: p.id, organisationId: p.organisationId, role: p.role ?? "member", kind: p.kind ?? "person", name: p.name ?? "Someone" },
  keyRef: "key_test",
  sessionId,
});

export async function call(ctx: McpCtx, name: string, args: Record<string, unknown> = {}): Promise<McpToolResult & { data: Record<string, any> }> {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  const result = res!.result as McpToolResult;
  const problems = schemaProblems(name, result);
  if (problems.length) throw new Error(`${name}'s answer does not match its output schema (lib/mcp/output-schemas.ts): ${problems.join("; ")}`);
  return { ...result, data: (result.structuredContent ?? {}) as Record<string, any> };
}

const typeOf = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/**
 * What in an answer its tool's output schema does not say: a field it names with another type, and (in an answer
 * that is not a refusal, whose fields each refusal adds as it needs) a field it does not name at all.
 */
export function schemaProblems(name: string, result: McpToolResult): string[] {
  const schema = OUTPUT_SCHEMAS[name] as { properties?: Record<string, { type?: string | string[] }> } | undefined;
  const data = result.structuredContent;
  if (!schema || !data) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const declared = schema.properties?.[k]?.type;
    if (declared === undefined) {
      if (!result.isError) out.push(`"${k}" (${typeOf(v)}) is not named`);
      continue;
    }
    if (!(Array.isArray(declared) ? declared : [declared]).includes(typeOf(v))) out.push(`"${k}" is ${typeOf(v)}, not ${String(declared)}`);
  }
  return out;
}

export const key = () => randomId();
