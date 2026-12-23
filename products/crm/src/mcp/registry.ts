import { z } from "zod/v3";
import { toJsonSchema } from "@codefox/shared/mcp/json-schema.ts";
import type { McpToolAnnotations, McpToolDef, McpToolResult, McpToolset } from "@codefox/shared/mcp/server.ts";

/**
 * `registerTool` and nothing else, over the suite's tool core (`@codefox/shared/mcp/server.ts`): the zod
 * shape becomes JSON Schema, and the handler gets the arguments parsed.
 */

export type ToolOutput = {
  content: Array<{ type: "text"; text: string } | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } }>;
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
};

/** A zod raw shape (nearly every tool), or one zod object (a tool that must be strict). */
export type ToolInput = z.ZodRawShape | z.ZodTypeAny;

export interface ToolConfig<Input extends ToolInput> {
  title?: string;
  description?: string;
  inputSchema?: Input;
  annotations?: McpToolAnnotations;
}

export type ToolArgs<Input> = Input extends z.ZodTypeAny ? z.output<Input> : Input extends z.ZodRawShape ? z.objectOutputType<Input, z.ZodTypeAny> : Record<string, never>;

export interface ToolServer {
  registerTool<Input extends ToolInput = Record<string, never>>(
    name: string,
    config: ToolConfig<Input>,
    handler: (args: ToolArgs<Input>) => ToolOutput | Promise<ToolOutput>,
  ): unknown;
}

/** The refusal's wording is the one clients already read. */
export class ToolRegistry implements ToolServer {
  readonly tools: McpToolset<unknown> = [];

  registerTool<Input extends ToolInput = Record<string, never>>(
    name: string,
    config: ToolConfig<Input>,
    handler: (args: ToolArgs<Input>) => ToolOutput | Promise<ToolOutput>,
  ): void {
    const given = config.inputSchema;
    const schema: z.ZodTypeAny = given && "_def" in given ? (given as z.ZodTypeAny) : z.object((given ?? {}) as z.ZodRawShape);
    const def: McpToolDef = {
      name,
      description: config.description ?? "",
      ...(config.title ? { title: config.title } : {}),
      inputSchema: toJsonSchema(schema),
      ...(config.annotations ? { annotations: { ...config.annotations } } : {}),
    };
    this.tools.push({
      def,
      handler: async (_ctx, args) => {
        const parsed = await schema.safeParseAsync(args ?? {});
        if (!parsed.success) {
          return {
            content: [{ type: "text", text: `MCP error -32602: Input validation error: Invalid arguments for tool ${name}: ${parsed.error.message}` }],
            isError: true,
          };
        }
        return (await handler(parsed.data as ToolArgs<Input>)) as McpToolResult;
      },
    });
  }
}
