import { z } from "zod/v4";
import type { McpToolset as SharedToolset } from "@codefox/shared/mcp/server.ts";
import { errorResult, jsonResult, structuredResult } from "@codefox/shared/mcp/tool-kit.ts";
import type { Actor } from "@/lib/access/actor";
import { wireError } from "@/lib/api/errors";
import type { McpToolDef } from "./server";

/** The scope is enforced by the server. A domain refusal is a result, never a protocol error. */
export interface WorkMcpCtx { actor: Actor }
export type WorkToolset = SharedToolset<WorkMcpCtx, McpToolDef>;

type Op = (actor: Actor, input: unknown) => Promise<unknown>;

const schemaOf = (s: z.ZodType) => {
  const { $schema: _drop, ...rest } = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return rest;
};

export function tool(
  def: { name: string; title: string; description: string; scope: "read" | "readwrite"; destructive?: boolean; idempotent?: boolean },
  schema: z.ZodType,
  op: Op,
): WorkToolset[number] {
  return {
    def: {
      name: def.name, title: def.title, description: def.description, scope: def.scope,
      inputSchema: schemaOf(schema),
      annotations: {
        readOnlyHint: def.scope === "read",
        destructiveHint: def.destructive ?? false,
        idempotentHint: def.idempotent ?? def.scope === "read",
        openWorldHint: false,
      },
    },
    handler: async (ctx, args) => {
      try {
        const value = await op(ctx.actor, args);
        if (value && typeof value === "object" && !Array.isArray(value))
          return structuredResult(value as Record<string, unknown>);
        return { ...jsonResult(value), structuredContent: { result: value } };
      } catch (e) {
        const { code, message, details } = wireError(e);
        return { ...errorResult(`${code}: ${message}`), structuredContent: { error: { code, message, ...(details ? { details } : {}) } } };
      }
    },
  };
}
