/**
 * The tool core and a product's internal tool endpoint (`POST /api/suite/tools`), which only the `foxden` gateway
 * calls, with its 60-second token. A product speaks no MCP: one JSON request, `{ method, params }`, answered `{
 * result }` or `{ error }`. Definitions and results keep MCP's shape, so the gateway passes them through.
 * Pure: no db, fetch, env or third-party import. Identity arrives as an opaque `Ctx` the product verified.
 */

import { unknownToolMessage } from "./contract.ts";
import { FILE_VERBS, fileVerbName, folderTools, listFolders, type ToolFolder } from "./files.ts";
import { carriesOver, queryName, type QueryEngine } from "../query/contract.ts";
import { parseQuery, QueryError, typesOf, type Query } from "../query/parse.ts";
import { errorResult } from "./tool-kit.ts";
import { readJson } from "../http/body.ts";

export interface McpServerInfo {
  name: string;
  title: string;
  version: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  /** Plain JSON Schema: the MCP wire format, not zod. */
  inputSchema: Record<string, unknown>;
  /** Optional human title (2025-06-18 spec addition). */
  title?: string;
  /**
   * Hints for a client, never a security boundary. Set them explicitly on every tool: `destructiveHint` and
   * `openWorldHint` both default to TRUE, so a harmless read that leaves them off is advertised as a world-touching
   * destructive call.
   */
  annotations?: McpToolAnnotations;
  /**
   * Echo-back confirmation, honoured only when `annotations.destructiveHint` is true: refused unless `args.confirm`
   * equals `String(args[arg])`. The tool's inputSchema declares `confirm` itself. It stops the one-call slip; the
   * handler's own guard is the authorization.
   */
  confirm?: { arg: string };
}

export interface McpToolAnnotations {
  /** True when the tool only reads. Implies nothing is destroyed. */
  readOnlyHint?: boolean;
  /** True when a call can remove or overwrite something the user had. */
  destructiveHint?: boolean;
  /** True when calling twice is the same as calling once. */
  idempotentHint?: boolean;
  /** True when the tool reaches something outside this server's own data. */
  openWorldHint?: boolean;
}

export interface McpTextContent {
  type: "text";
  text: string;
}

/** A file in a tool result (MCP embedded resource, 2025-06-18): base64 bytes, built by `file-result.ts`. */
export interface McpResourceContent {
  type: "resource";
  resource: { uri: string; mimeType: string; blob: string };
}

export interface McpToolResult {
  content: McpTextContent[];
  /**
   * Files this result carries. Apart from `content`, so a reader still finds only text there; `toWireResult` puts
   * them after the text blocks.
   */
  attachments?: McpResourceContent[];
  /**
   * The same payload as an object. The text block stays for clients that don't read it. A file verb's answer
   * (`files.ts`) is data alone, for the gateway.
   */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type McpToolHandler<Ctx> = (ctx: Ctx, args: Record<string, unknown>) => Promise<McpToolResult>;

export type McpToolset<Ctx, Def extends McpToolDef = McpToolDef> = {
  def: Def;
  handler: McpToolHandler<Ctx>;
}[];

export interface McpPromptArgument {
  name: string;
  description: string;
  required?: boolean;
}

export interface McpPromptDef {
  name: string;
  title: string;
  description: string;
  arguments: McpPromptArgument[];
}

export interface McpPrompt {
  def: McpPromptDef;
  /** Renders the prompt body. Arguments arrive as the client sent them, unvalidated. */
  render: (args: Record<string, string>) => string;
}

// Audit hooks (`createMcpDispatchHooks` in `audit-rail.ts`). Optional, so this module stays pure.

export type McpCallStatus = "succeeded" | "failed" | "refused";

/** Never allowed to throw on the request path: audit must not gate serving. */
export type McpAuditCall<Ctx> = (event: {
  ctx: Ctx;
  tool: string;
  status: McpCallStatus;
  errorCode: string | null;
  bytesIn: number;
  bytesOut: number;
  startedAt: Date;
  finishedAt: Date;
}) => void | Promise<void>;

/**
 * Read BEFORE dispatch. A snake_case refusal code when Admin has parked this key, identity or tool, otherwise
 * null.
 */
export type McpRefusalCheck<Ctx> = (input: {
  ctx: Ctx;
  tool: string;
  /** Set when nobody calls the tool: a query (`query.activity`) reads what it shows, so its switch-off holds there too. */
  query?: string;
}) => Promise<string | null>;

/** Awaited once per message; the implementation single-flights and rate-limits itself. */
export type McpMaintenanceTrigger = () => Promise<void>;

export interface McpDispatchHooks<Ctx> {
  audit?: McpAuditCall<Ctx>;
  checkRefusal?: McpRefusalCheck<Ctx>;
  maintenance?: McpMaintenanceTrigger;
}

/** A measurement, never content. Clamped to `max` when given. */
function safeByteLen(value: unknown, max = Infinity): number {
  try {
    return Math.min(Buffer.byteLength(JSON.stringify(value) ?? "", "utf8"), max);
  } catch {
    return 0;
  }
}

async function safeAudit<Ctx>(audit: McpAuditCall<Ctx> | undefined, event: Parameters<McpAuditCall<Ctx>>[0]): Promise<void> {
  if (!audit) return;
  try {
    // A hook that must be counted before the next call hands back its promise; most do not.
    await audit(event);
  } catch {
    /* audit must not gate serving */
  }
}

/** What the endpoint answers: a result, or an error for a request it could not serve. */
export interface ToolResponse {
  result?: unknown;
  error?: { code: ToolErrorCode; message: string };
}

/** Why a request was not served; the gateway reads the code, a person reads the message. */
export type ToolErrorCode = "bad_request" | "unknown_method" | "unknown_tool" | "unknown_prompt" | "unknown_folder";

/**
 * Never echoes Error.message, which may leak internal detail. A snake_case `.code` is a safe signal the model can
 * act on.
 */
function safeToolFailure(name: string, e: unknown): string {
  const code =
    e && typeof (e as { code?: unknown }).code === "string" && /^[a-z0-9_]+$/.test((e as { code: string }).code)
      ? (e as { code: string }).code
      : null;
  return code ? `Tool ${name} failed (${code}).` : `Tool ${name} failed.`;
}

const fail = (code: ToolErrorCode, message: string): ToolResponse => ({ error: { code, message } });

const objectOrEmpty = (value: unknown): Record<string, unknown> =>
  (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** A product-side refusal of one call, decided before the refusal check. */
export interface McpCallDenial {
  /** Model-facing text. */
  text: string;
  /** Fixed snake_case token for the outbox. */
  errorCode: string;
}

export interface McpServerOptions<Ctx, Def extends McpToolDef> {
  serverInfo: McpServerInfo;
  /** The product's guide for agents (call order, where ids come from), answered by `guide`. */
  instructions?: string;
  /** Unset, the product has none. */
  prompts?: McpPrompt[];
  /** The product's content as files (`files.ts`). Unset, it has none: `files/folders` answers an empty list. */
  folders?: readonly ToolFolder<Ctx>[];
  /**
   * The product's records as a read-only `select` sees them. A query is checked and recorded as one read-only tool
   * per record type, `query.<type>`, so a product whose `authorizeCall` looks its definition up by name must answer
   * these names too.
   */
  query?: QueryEngine<Ctx>;
  /** Tools that went, by name, each with what does its job now. A call to one is answered with that sentence. */
  gone?: Readonly<Record<string, string>>;
  /** Which tools tools/list shows this caller. Defaults to all of them. */
  listFilter?: (def: Def, ctx: Ctx) => boolean;
  /**
   * Run before the audit rail's refusal check. A denial is audited as `failed`, not `refused`: `refused` means the
   * admin console parked this call.
   */
  authorizeCall?: (def: Def, ctx: Ctx) => McpCallDenial | null;
  hooks?: McpDispatchHooks<Ctx>;
  /**
   * For tools that leave `confirm` out of their schemas: tools/list adds it to a copy of the inputSchema and strips
   * the `confirm` key. Default off.
   */
  advertiseConfirm?: boolean;
  /**
   * A handler that throws answers `Tool <name> failed: <message>`, echoing the error to the model. Default off: the
   * generic text never leaks internal detail.
   */
  exposeThrownMessage?: boolean;
  /** Clamps `bytesIn` / `bytesOut` for the audit event. Default: unclamped. */
  maxByteCount?: number;
  /**
   * The value `args.confirm` must equal, or null when this call needs no confirmation. When set it replaces the
   * default rule for every tool.
   */
  confirmValue?: (def: Def, args: Record<string, unknown>) => string | null;
  /** Default: `Tool <name> refused: <code>. Contact your workspace admin.` */
  refusalText?: (name: string, code: string) => string;
}

export function listTools<Ctx, Def extends McpToolDef>(ctx: Ctx, tools: McpToolset<Ctx, Def>, options: McpServerOptions<Ctx, Def>) {
  const visible = options.listFilter ? tools.filter((t) => options.listFilter!(t.def, ctx)) : tools;
  return visible.map((t) => (options.advertiseConfirm ? advertisedDef(t.def) : t.def));
}

/**
 * The product's gate, the confirm echo, the audit rail's refusal check (fails closed), the handler, and one audit
 * event whatever happened. Null only for a name the product does not have.
 */
export async function runToolCall<Ctx, Def extends McpToolDef>(
  name: string,
  rawArgs: unknown,
  ctx: Ctx,
  tools: McpToolset<Ctx, Def>,
  options: McpServerOptions<Ctx, Def>,
): Promise<ReturnType<typeof toWireResult> | null> {
  const tool = tools.find((t) => t.def.name === name);
  return tool ? runGuarded([tool.def], objectOrEmpty(rawArgs), ctx, (args) => tool.handler(ctx, args), options) : null;
}

/**
 * One definition or, for a query, one per record type: every one must be let through before the handler runs, and
 * each leaves its own audit event. Where one is refused the others are `failed` (`not_run`), since nobody refused
 * them.
 */
async function runGuarded<Ctx, Def extends McpToolDef>(
  defs: readonly Def[],
  args: Record<string, unknown>,
  ctx: Ctx,
  handler: (args: Record<string, unknown>) => Promise<McpToolResult>,
  options: McpServerOptions<Ctx, Def>,
  /** For a query: the tools that show what a definition's record type does. */
  shownBy: (def: Def) => readonly string[] = () => [],
): Promise<ReturnType<typeof toWireResult>> {
  const { hooks = {}, maxByteCount } = options;
  const byteLen = (value: unknown) => safeByteLen(value, maxByteCount);
  const bytesIn = byteLen(args);
  const startedAt = new Date();
  const answer = async (result: McpToolResult, status: McpCallStatus, errorCode: string | null, about: Def | null = null) => {
    for (const def of defs) {
      const own = about === null || about === def;
      await safeAudit(hooks.audit, {
        ctx, tool: def.name, status: own ? status : "failed", errorCode: own ? errorCode : "not_run",
        bytesIn, bytesOut: byteLen(result), startedAt, finishedAt: new Date(),
      });
    }
    return toWireResult(result);
  };
  const refusal = (text: string): McpToolResult => ({ content: [{ type: "text", text }], isError: true });

  for (const def of defs) {
    const denial = options.authorizeCall?.(def, ctx) ?? null;
    if (denial) return answer(refusal(denial.text), "failed", denial.errorCode, def);

    // Before the rail and the handler: a destructive tool does nothing until the caller repeats the id. Audited as
    // `failed`: no admin refused anything.
    const expected = options.confirmValue
      ? options.confirmValue(def, args)
      : def.confirm && def.annotations?.destructiveHint === true
        ? String(args[def.confirm.arg] ?? "")
        : null;
    if (expected !== null && args.confirm !== expected) {
      return answer(refusal(`Confirmation required: call again with confirm set to "${expected}".`), "failed", "confirmation_required", def);
    }

    // A directive read that throws fails CLOSED: the rail could not say this call is allowed, so it is not.
    let refusalCode: string | null;
    let through: string | undefined;
    try {
      refusalCode = (await hooks.checkRefusal?.({ ctx, tool: def.name })) ?? null;
      for (const tool of refusalCode ? [] : shownBy(def)) {
        const code = (await hooks.checkRefusal?.({ ctx, tool, query: def.name })) ?? null;
        if (!carriesOver(code)) continue;
        [refusalCode, through] = [code, tool];
        break;
      }
    } catch (e) {
      console.error(`Refusal check for ${def.name} threw:`, e);
      refusalCode = "directive_unavailable";
    }
    if (refusalCode) {
      const text = options.refusalText ? options.refusalText(def.name, refusalCode) : `Tool ${def.name} refused: ${refusalCode}. Contact your workspace admin.`;
      return answer(refusal(through ? `${text} It reads what ${through} shows, and ${through} is switched off.` : text), "refused", refusalCode, def);
    }
  }

  try {
    const result = await handler(args);
    // A handler-returned `isError` is a tool-side failure (`failed`), its errorCode a fixed token.
    return answer(result, result.isError ? "failed" : "succeeded", result.isError ? "tool_error" : null);
  } catch (e) {
    // The raw message may carry internal detail, so it goes to stderr and the model gets the generic text.
    const name = defs.map((d) => d.name).join(", ");
    console.error(`Tool ${name} threw:`, e);
    const text = options.exposeThrownMessage ? `Tool ${name} failed: ${e instanceof Error ? e.message : String(e)}` : safeToolFailure(name, e);
    return answer(refusal(text), "failed", "handler_threw");
  }
}

/** A query it will not run, as a result the agent reads; `code` tells the shell a mistake from a slow one. */
const queryRefusal = (error: QueryError): McpToolResult => ({ ...errorResult(error.message), structuredContent: { code: error.code } });

/**
 * One that cannot be read names no record type for certain: nothing is read or recorded. The query's text is
 * measured for the record and never kept.
 */
async function runQuery<Ctx, Def extends McpToolDef>(text: unknown, ctx: Ctx, engine: QueryEngine<Ctx>, options: McpServerOptions<Ctx, Def>) {
  let query: Query;
  try {
    query = parseQuery(typeof text === "string" ? text : "");
  } catch (e) {
    if (e instanceof QueryError) return queryRefusal(e);
    throw e;
  }
  const unknown = typesOf(query).find((name) => !engine.types.some((t) => t.name === name));
  if (unknown !== undefined) return queryRefusal(new QueryError(`There is no record type ${unknown.slice(0, 64)}. There are ${engine.types.map((t) => t.name).join(", ")}.`));
  // Plain definitions, as a folder's verbs are; `Def` adds only what a product's own gate reads of its own tools.
  const defs = typesOf(query).map((name) => ({
    name: queryName(name),
    description: `Read ${name} records with a query`,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  })) as unknown as Def[];
  return runGuarded(defs, { sql: text }, ctx, async () => {
    try {
      return { content: [], structuredContent: { ...(await engine.run(ctx, query)) } };
    } catch (e) {
      if (e instanceof QueryError) return queryRefusal(e);
      throw e;
    }
  }, options, (def) => engine.types.find((t) => queryName(t.name) === def.name)?.tools ?? []);
}

/** Anything else on the object is ignored. */
export async function handleToolRequest<Ctx, Def extends McpToolDef>(
  body: unknown,
  ctx: Ctx,
  tools: McpToolset<Ctx, Def>,
  options: McpServerOptions<Ctx, Def>,
): Promise<ToolResponse> {
  const { hooks = {}, prompts = [] } = options;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return fail("bad_request", "Expected one { method, params } object.");
  const method = typeof (body as { method?: unknown }).method === "string" ? (body as { method: string }).method : "";
  const params = objectOrEmpty((body as { params?: unknown }).params);
  // A call waits for the directive poll: it is what makes a key.disable hold within a minute when no worker runs.
  // Anything else only starts it.
  if (hooks.maintenance) {
    const poll = Promise.resolve().then(() => hooks.maintenance!()).catch(() => {});
    if (method === "tools/call" || method === "query/run" || method.startsWith("files/")) await poll;
  }

  switch (method) {
    case "guide":
      return { result: { instructions: options.instructions ?? null } };
    case "tools/list":
      return { result: { tools: listTools(ctx, tools, options) } };
    case "prompts/list":
      return { result: { prompts: prompts.map((p) => p.def) } };
    case "prompts/get": {
      const name = typeof params.name === "string" ? params.name : "";
      const prompt = prompts.find((p) => p.def.name === name);
      if (!prompt) return fail("unknown_prompt", `Unknown prompt: ${name.slice(0, 64)}`);
      // Arguments are strings; anything else is dropped rather than stringified, so `[object Object]` never lands in a prompt.
      const args = Object.fromEntries(
        Object.entries(objectOrEmpty(params.arguments)).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      return { result: { description: prompt.def.description, messages: [{ role: "user", content: { type: "text", text: prompt.render(args) } }] } };
    }
    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const result = await runToolCall(name, params.arguments, ctx, tools, options);
      return result ? { result } : fail("unknown_tool", unknownToolMessage(name, options.gone));
    }
    // What replaced a tool, asked by the shell without calling anything.
    case "tools/gone": {
      const name = typeof params.name === "string" ? params.name : "";
      return { result: { message: options.gone && Object.hasOwn(options.gone, name) ? unknownToolMessage(name, options.gone) : null } };
    }
    case "files/folders":
      return { result: { folders: listFolders(ctx, options.folders ?? []) } };
    // Its record types, or one of them in full. A product with none answers an empty list, and runs no query.
    case "query/describe": {
      const type = typeof params.type === "string" ? await options.query?.describe(ctx, params.type) : null;
      return { result: { types: options.query?.types ?? [], ...(type ? { type } : {}) } };
    }
    case "query/run":
      if (options.query) return { result: await runQuery(params.sql, ctx, options.query, options) };
  }
  const verb = FILE_VERBS.find((v) => method === `files/${v}`);
  if (verb) {
    const { folder: path, ...args } = params;
    const folder = options.folders?.find((f) => f.path === path && (f.visible?.(ctx) ?? true));
    // The verbs are plain definitions; `Def` adds only what a product's own gate reads of its own tools.
    const verbs = folder ? (folderTools(folder) as McpToolset<Ctx, Def>) : [];
    const result = await runToolCall(fileVerbName(String(path), verb), args, ctx, verbs, options);
    return result ? { result } : fail("unknown_folder", `No such folder, or it cannot ${verb}: ${String(path).slice(0, 64)}`);
  }
  return fail("unknown_method", `Unknown method: ${method.slice(0, 64)}`);
}

/** Text first, then attachments as embedded resources. */
export function toWireResult(result: McpToolResult): Omit<McpToolResult, "attachments" | "content"> & {
  content: Array<McpTextContent | McpResourceContent>;
} {
  const { attachments, ...rest } = result;
  return attachments?.length ? { ...rest, content: [...rest.content, ...attachments] } : rest;
}

/** No `confirm` key, and a `confirm` property in the input schema when the tool is gated. */
function advertisedDef<Def extends McpToolDef>(def: Def): Omit<Def, "confirm"> {
  const { confirm, ...rest } = def;
  if (!confirm) return rest;
  const schema = rest.inputSchema as { properties?: Record<string, unknown> };
  return {
    ...rest,
    inputSchema: {
      ...rest.inputSchema,
      properties: {
        ...(schema.properties ?? {}),
        confirm: {
          type: "string",
          description: `Repeat the ${confirm.arg} value to confirm this irreversible action.`,
        },
      },
    },
  };
}

/** The most one request may carry: a save of a long page with its file is the largest. */
export const TOOL_REQUEST_MAX_BYTES = 4 * 1024 * 1024;

export { TOOL_ENDPOINT_PATH } from "./connect.ts";

/** The header that carries the gateway client's session, for a product that keys state by it (Library). */
export const TOOL_SESSION_HEADER = "x-foxden-session";

export interface ToolEndpointOptions<Auth> {
  /** The product's own auth of the gateway's token: the verified identity, or the refusal to send. */
  authenticate: (req: Request) => Promise<Auth | Response>;
  dispatch: (body: unknown, auth: Auth, req: Request) => Promise<ToolResponse>;
  /** Headers for an answer (Pampas: its rate-limit headers). */
  responseHeaders?: (auth: Auth) => Record<string, string>;
  /** The body cap, when a product's uploads need more than `TOOL_REQUEST_MAX_BYTES` (Library). */
  maxBytes?: number;
}

/**
 * The gateway's backend and nothing else. The product's auth first (a bare `Bearer` 401: there is no sign-in here
 * to discover), then one bounded JSON body. 200 with `{ result }`, 400 with `{ error }`.
 */
export async function serveToolEndpoint<Auth>(req: Request, options: ToolEndpointOptions<Auth>): Promise<Response> {
  const auth = await options.authenticate(req);
  if (auth instanceof Response) return auth;
  // Bounded before any tool schema sees it: a byte cap and the structural limits (GHSA-mrhx-c7xc-m3w5).
  const read = await readJson(req, options.maxBytes ?? TOOL_REQUEST_MAX_BYTES, { anyContentType: true });
  if (!read.ok) {
    return Response.json(fail("bad_request", "The request is not one JSON object within the size limit."), {
      status: read.error === "payload_too_large" ? 413 : 400,
    });
  }
  const res = await options.dispatch(read.value, auth, req);
  return Response.json(res, { status: res.error ? 400 : 200, headers: options.responseHeaders?.(auth) });
}
