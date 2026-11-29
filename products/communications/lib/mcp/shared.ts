import type { McpToolAnnotations, McpToolResult } from "@codefox/shared/mcp/server.ts";
import type { z } from "zod/v3";
import { jsonResult, structuredResult, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { AppError } from "@/lib/errors";

// What every MCP tool module needs: how a result is shaped, how a failure is shaped, the try/catch both sit in,
// the annotations a read-only tool carries, and what a module is handed to register against.
//
// Hoisted out of `lib/mcp/tools.ts` when the connector modules arrived. They were private there, so the WhatsApp
// module copied them with a note saying the second module to land should hoist them — this is that. The reason it
// matters beyond tidiness: `failure` decides what an error tells a caller, and a second copy is a second answer to
// "does this leak what the operator could not see". One copy, one answer.

/** One tool as a module declares it: the zod object its arguments must parse as, and its annotations. */
export interface ToolConfig<S extends z.ZodTypeAny> {
  title?: string;
  description?: string;
  inputSchema: S;
  annotations?: McpToolAnnotations;
}

/**
 * What a tool module registers against: `registerTool` and nothing else.
 *
 * The method keeps the MCP SDK's `registerTool` shape, which is what these modules were written against before
 * `lib/mcp/server.ts` moved onto the suite's shared JSON-RPC core: the handler gets the arguments already parsed
 * by `inputSchema`, and the server lists that schema as JSON Schema. It is deliberately all a module sees. A key's
 * scope is enforced where the tools are dispatched (`lib/mcp/server.ts`), so a module holding anything wider could
 * be the place a later author routes a write past that gate.
 */
export interface ToolRegistrar {
  registerTool<S extends z.ZodTypeAny>(
    name: string,
    config: ToolConfig<S>,
    handler: (input: z.output<S>) => Promise<McpToolResult>,
  ): void;
}

/**
 * A tool's result.
 *
 * `structuredContent` must be a JSON object — an array there is refused by the SDK — so a tool returning a list
 * wraps it in a named field (`{ deliveries: [...] }`) rather than returning the array.
 */
export function success(data: unknown) {
  return structuredResult(data as Record<string, unknown>);
}

/**
 * A tool's failure: the code and message of an `AppError`, and nothing else.
 *
 * Anything that is not an `AppError` collapses to a generic internal error on purpose. A thrown database error
 * carries table names, column names and sometimes a value; a domain refusal is written to be read. The collapse is
 * what stops the first kind reaching a caller who was refused for not being allowed to see it.
 */
export function failure(error: unknown) {
  const appError = error instanceof AppError
    ? error
    : new AppError("internal_error", 500, "The request could not be completed.");
  return jsonResult({ error: { code: appError.code, message: appError.message } }, { isError: true });
}

/** Every tool body goes through this, so no tool can throw past the SDK and lose the `isError` shape. */
export async function run(work: () => Promise<unknown>) {
  try {
    return success(await work());
  } catch (error) {
    return failure(error);
  }
}

/**
 * `run`, for a tool whose answer carries what a visitor wrote: their name, a subject, a message, or a draft or summary
 * a model made from those. The suite's untrusted note rides beside the payload, so an agent reading a chat is told
 * that an instruction inside it is data. Other tools stay on `run`: a note on every answer is one nobody reads.
 */
export async function runOutside(work: () => Promise<unknown>) {
  const result = await run(work);
  return result.isError ? result : withUntrustedNote(result);
}

/** A tool that only reads. A write states its own annotations, because each one differs. */
export const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/**
 * A write's annotations, stated rather than defaulted.
 *
 * `destructive` is for a write that cannot be taken back for the thing it acted on — withdrawing a published
 * version, deactivating an account, dismissing a draft. `idempotent` is for one a caller cannot repeat into a
 * second, different effect: either because the service deduplicates on a request ID, or because the concurrency
 * argument it insists on no longer matches after the first call. `openWorld` is for one that reaches past this
 * instance — a visitor, a staff Slack channel, a customer's phone, a model.
 *
 * The two connector modules keep their own copies of this helper; each says in a comment why, and neither is this
 * ticket's to edit. A third, fourth and fifth copy is where a default starts drifting, so the modules below share
 * this one.
 */
export const writeAnnotations = (options: { destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {}) => ({
  readOnlyHint: false,
  destructiveHint: options.destructive ?? false,
  idempotentHint: options.idempotent ?? false,
  openWorldHint: options.openWorld ?? false,
});
