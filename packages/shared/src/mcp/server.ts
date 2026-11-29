/**
 * MCP protocol core — the JSON-RPC surface behind a product's POST /api/mcp.
 *
 * Deliberately hand-rolled and STATELESS (the Arctic house pattern). A
 * tools-only MCP server over the Streamable HTTP transport needs exactly five
 * methods (server/discover, initialize, ping, tools/list, tools/call) plus
 * notification tolerance, and two more when a product injects prompts
 * (prompts/list, prompts/get). The official SDK's transport wants a Node req/res
 * pair and session plumbing we'd have to adapt around Next's fetch-shaped
 * handlers; stateless means any replica answers any request: nothing to GC.
 *
 * **Two eras, one core** (`revision.ts`). A request whose `_meta` names the
 * 2026-07-28 revision is served by it: no handshake, `server/discover`, a
 * `resultType` and the server's identity on every result, freshness hints on
 * lists, and the HTTP statuses and header checks it names. Every other request
 * is served exactly as before, `initialize` included, so a client on 2025-06-18
 * or older sees no change at all.
 *
 * **Why this is here and not written twice.** Corsac wrote it first and Pampas
 * forked it; the two copies differed only in the product's server info, the
 * shape of the identity, Pampas' key-scope gate and its prompts. Everything
 * that decides protocol behaviour — the envelope checks, the error codes, the
 * refusal-before-dispatch order, the model-facing failure text — is one copy
 * now, so a fix to the protocol lands in both products at once.
 *
 * Arctic (`lib/mcp-server.ts`) runs on it too, with three options only it
 * sets — `advertiseConfirm`, `exposeThrownMessage` and `maxByteCount`, which are exactly where its wire
 * behaviour predates this file, and every default below is Corsac's and
 * Pampas'. Admin (`apps/auth/src/mcp/protocol.ts`) runs on it as well, keeping
 * its own hook contract as a thin adapter; the two options only it sets are
 * `confirmValue` (its confirm gate may ask for nothing, or for "N people")
 * and `refusalText` (its refusals read `Refused: <code>`).
 *
 * Pure: no db, no fetch, no env, no third-party import. Identity arrives as an
 * opaque `Ctx` the product verified, tools arrive injected — which is what
 * keeps each product's server unit-testable and every data rule in its tools.
 */

import { unknownToolMessage } from "./contract.ts";
import { readJson } from "../http/body.ts";
import {
  discoverResult,
  LEGACY_PROTOCOL_VERSIONS,
  mcpHeaderRefusal,
  mcpHttpStatus,
  modernResult,
  requestRevision,
} from "./revision.ts";

export { MODERN_PROTOCOL_VERSION, SUPPORTED_PROTOCOL_VERSIONS } from "./revision.ts";

/**
 * The newest handshake revision: what `initialize` answers a version it does not know. The newest
 * revision of all is `MODERN_PROTOCOL_VERSION`, which has no `initialize` (`revision.ts`).
 */
export const LATEST_PROTOCOL_VERSION = LEGACY_PROTOCOL_VERSIONS[0]!;

export interface McpServerInfo {
  name: string;
  title: string;
  version: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  /** Plain JSON Schema — the MCP wire format, not zod. */
  inputSchema: Record<string, unknown>;
  /** Optional human title (2025-06-18 spec addition). */
  title?: string;
  /**
   * Behavioural hints (2025-03-26 spec). Advisory, never a security boundary —
   * a client must not decide what it is ALLOWED to do from these. They exist so
   * a client knows what to confirm with the user before calling, which matters
   * a great deal when a tool emails real people.
   *
   * Set them explicitly on every tool, including the boring ones: the spec's
   * defaults are hostile to omission. `destructiveHint` and `openWorldHint`
   * both default to TRUE, so a harmless read that leaves them off is advertised
   * as a world-touching destructive call. Each product's annotation contract
   * test keeps this honest.
   */
  annotations?: McpToolAnnotations;
  /**
   * Echo-back confirmation for an irreversible call. Honoured only when
   * `annotations.destructiveHint` is true: tools/call refuses unless
   * `args.confirm` equals `String(args[arg])`, so the caller has to name what
   * it is destroying twice. The tool's inputSchema declares `confirm` itself
   * ("Repeat the <arg> value to confirm this irreversible action.").
   *
   * Like the hints, this is not an authorization boundary — the handler's own
   * guard is. It stops the one-call slip, not a determined caller.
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
   * Files this result carries (`fileToolResult`). Kept apart from `content` so
   * every reader of a result still finds only text there; `toWireResult` puts
   * them after the text blocks when the answer is written to the client.
   */
  attachments?: McpResourceContent[];
  /**
   * The same payload as a real object (2025-06-18). Clients that understand it
   * skip re-parsing the text block; the text block stays for the ones that
   * don't, so the two are always the SAME data — never one without the other.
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

// ---- Audit / control-plane hooks --------------------------------------------
//
// A product wires these to its audit rail (`createMcpDispatchHooks` in
// `audit-rail.ts`). They stay OPTIONAL so this module remains pure — which is
// what lets a product's server tests exercise `handleMcpMessage` without a
// database or an admin console. With no hooks passed, dispatch behaves exactly
// as it did before the audit rail existed, which is also the shape a
// self-hoster with no console runs in.

export type McpCallStatus = "succeeded" | "failed" | "refused";

/** Report a completed tool call to the outbox. Never allowed to throw on the
 *  request path — the wrapper below catches, because audit must not gate
 *  serving. */
export type McpAuditCall<Ctx> = (event: {
  ctx: Ctx;
  tool: string;
  status: McpCallStatus;
  errorCode: string | null;
  bytesIn: number;
  bytesOut: number;
  startedAt: Date;
  finishedAt: Date;
}) => void;

/** Consult local directive state BEFORE dispatch. Returns a snake_case refusal
 *  code when admin has parked this key / identity / tool, otherwise null. */
export type McpRefusalCheck<Ctx> = (input: { ctx: Ctx; tool: string }) => Promise<string | null>;

/** Poll admin for directives. Awaited once per message; the implementation
 *  single-flights and rate-limits itself. */
export type McpMaintenanceTrigger = () => Promise<void>;

export interface McpDispatchHooks<Ctx> {
  audit?: McpAuditCall<Ctx>;
  checkRefusal?: McpRefusalCheck<Ctx>;
  maintenance?: McpMaintenanceTrigger;
}

/** Structural size of a payload, for the outbox. A measurement, never content
 *  — same rule as `llm_usage`. JSON length is a defensible approximation.
 *  Clamped to `max` when given (Arctic: the event schema's 10 MB ceiling). */
function safeByteLen(value: unknown, max = Infinity): number {
  try {
    return Math.min(Buffer.byteLength(JSON.stringify(value) ?? "", "utf8"), max);
  } catch {
    return 0;
  }
}

function safeAudit<Ctx>(audit: McpAuditCall<Ctx> | undefined, event: Parameters<McpAuditCall<Ctx>>[0]): void {
  if (!audit) return;
  try {
    audit(event);
  } catch {
    /* audit must not gate serving */
  }
}

type RpcId = string | number | null;

export interface McpRpcResponse {
  jsonrpc: "2.0";
  id: RpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/**
 * Model-facing text for an unexpected handler throw. Never echoes Error.message
 * (it may leak internal detail); surfaces a snake_case `.code` only when the
 * error carries one, since that is a stable, safe signal the model can act on.
 */
function safeToolFailure(name: string, e: unknown): string {
  const code =
    e && typeof (e as { code?: unknown }).code === "string" && /^[a-z0-9_]+$/.test((e as { code: string }).code)
      ? (e as { code: string }).code
      : null;
  return code ? `Tool ${name} failed (${code}).` : `Tool ${name} failed.`;
}

const ok = (id: RpcId, result: unknown): McpRpcResponse => ({ jsonrpc: "2.0", id, result });
const err = (id: RpcId, code: number, message: string): McpRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/** The methods whose modern result says how long it stays fresh (`revision.ts`). */
const CACHEABLE = new Set(["tools/list", "prompts/list"]);

const objectOrEmpty = (value: unknown): Record<string, unknown> =>
  (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;

/** A product-side refusal of one call, decided before the refusal check. */
export interface McpCallDenial {
  /** Model-facing text. */
  text: string;
  /** Fixed snake_case token for the outbox. */
  errorCode: string;
}

export interface McpServerOptions<Ctx, Def extends McpToolDef> {
  serverInfo: McpServerInfo;
  /** The `initialize` and `server/discover` capabilities. Defaults to `{ tools: {} }`. */
  capabilities?: Record<string, unknown>;
  /** The `initialize` and `server/discover` `instructions` block; omitted when unset. */
  instructions?: string;
  /**
   * Injected prompts. When unset the server does not speak prompts/list or
   * prompts/get at all (both answer Method not found); an empty array answers
   * them with nothing.
   */
  prompts?: McpPrompt[];
  /** Which tools tools/list shows this caller. Defaults to all of them. */
  listFilter?: (def: Def, ctx: Ctx) => boolean;
  /**
   * A product's own gate on a call (Pampas: key scope), run before the audit
   * rail's refusal check. A denial is a tool RESULT, audited as `failed`, not
   * `refused`: the rail's `refused` means "the admin console parked this call",
   * and conflating the two would make the console's refusal count unreadable.
   */
  authorizeCall?: (def: Def, ctx: Ctx) => McpCallDenial | null;
  hooks?: McpDispatchHooks<Ctx>;
  /**
   * tools/list strips each tool's `confirm` key and adds the `confirm`
   * property to its advertised inputSchema, instead of sending the definition
   * as written. Arctic's tools leave `confirm` out of their schemas and rely
   * on this; Corsac and Pampas declare it themselves (default: off, the def
   * goes out as-is). The listed definition is a copy — never mutated.
   */
  advertiseConfirm?: boolean;
  /**
   * A handler that throws answers `Tool <name> failed: <message>`, echoing the
   * error's message to the model (Arctic's long-standing text). Default off:
   * the generic `Tool <name> failed.` that never leaks internal detail.
   */
  exposeThrownMessage?: boolean;
  /** Clamp `bytesIn` / `bytesOut` for the audit event (Arctic: 10_000_000,
   *  the event schema's ceiling). Default: unclamped. */
  maxByteCount?: number;
  /**
   * The confirm gate decided by the product rather than by `def.confirm`: the
   * value `args.confirm` must equal, or null when this call needs no
   * confirmation. When set it replaces the default rule (a destructive def
   * with `confirm` echoes `String(args[arg])`) for every tool. Admin sets it:
   * its gate lives beside the def, may compute the value ("3 people"), and
   * asks for nothing when a call takes nothing away. Default: unset.
   */
  confirmValue?: (def: Def, args: Record<string, unknown>) => string | null;
  /**
   * Model-facing text for a call the refusal check refused. Default:
   * `Tool <name> refused: <code>. Contact your workspace admin.`; Admin's
   * long-standing text is `Refused: <code>`.
   */
  refusalText?: (name: string, code: string) => string;
}

/**
 * Handle one decoded POST body. Returns the JSON-RPC response to send, or null
 * when the message was a notification (HTTP 202, empty body). Its HTTP status
 * is `mcpHttpStatus(body, response)`: 200 for every legacy answer, as always.
 *
 * Batches are rejected rather than half-supported: the 2025-06-18 revision
 * removed them and no Claude client sends them.
 */
export async function handleMcpMessage<Ctx, Def extends McpToolDef>(
  body: unknown,
  ctx: Ctx,
  tools: McpToolset<Ctx, Def>,
  options: McpServerOptions<Ctx, Def>,
): Promise<McpRpcResponse | null> {
  const { hooks = {}, prompts, maxByteCount } = options;
  const byteLen = (value: unknown) => safeByteLen(value, maxByteCount);
  // Piggyback the directive poll on every message, BEFORE anything dispatches.
  // The trigger self-throttles to one call a minute and single-flights across
  // concurrent requests; awaiting it before a tools/call is what turns "the
  // product runs no worker" into "the product honours a key.disable inside a
  // minute". Every other message (initialize, ping, tools/list, a
  // notification) only starts it: none of them acts, and making a client's
  // handshake wait on a feed poll — up to the feed's HTTP timeout once a
  // minute — bought nothing. Errors are the trigger's own problem — it
  // swallows them, and so do we.
  if (hooks.maintenance) {
    const isCall =
      typeof body === "object" && body !== null && (body as { method?: unknown }).method === "tools/call";
    const poll = Promise.resolve()
      .then(() => hooks.maintenance!())
      .catch(() => {
        /* audit rail must not gate serving */
      });
    if (isCall) await poll;
  }
  if (Array.isArray(body) || typeof body !== "object" || body === null) {
    return err(null, -32600, "Expected a single JSON-RPC request object");
  }
  const msg = body as {
    jsonrpc?: unknown;
    id?: RpcId;
    method?: unknown;
    params?: unknown;
  };
  const method = typeof msg.method === "string" ? msg.method : "";
  const hasId = "id" in msg && msg.id !== undefined && msg.id !== null;

  // Notifications: no id → never answered. Unknown notification methods are
  // deliberately tolerated (initialized, cancelled, progress, ...).
  if (!hasId) return null;
  const id = msg.id as RpcId;

  if (msg.jsonrpc !== "2.0" || !method) {
    return err(id, -32600, "Not a JSON-RPC 2.0 request");
  }
  const params = objectOrEmpty(msg.params);
  // Which era this request is on (`revision.ts`). A modern request that is
  // malformed, or names a version we do not speak, is refused here with the
  // versions we do; a legacy one is served below exactly as it always was.
  const revision = requestRevision(params);
  if (!revision.ok) return { jsonrpc: "2.0", id, error: revision.error };
  // A modern request's every result carries `resultType` and our identity,
  // and a list says how long it stays fresh. A legacy result is untouched.
  const reply = (rid: RpcId, result: unknown): McpRpcResponse =>
    ok(rid, revision.modern ? modernResult(result as Record<string, unknown>, options.serverInfo, CACHEABLE.has(method)) : result);

  switch (method) {
    case "server/discover":
      // The stateless revision's one required method; answered on any request,
      // so a probe that sends no `_meta` still learns what we speak.
      return ok(
        id,
        discoverResult({
          serverInfo: options.serverInfo,
          capabilities: options.capabilities ?? { tools: {} },
          instructions: options.instructions,
        }),
      );

    case "initialize": {
      // Always the handshake era: a modern client never sends it.
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
      return ok(id, {
        protocolVersion: LEGACY_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : LATEST_PROTOCOL_VERSION,
        capabilities: options.capabilities ?? { tools: {} },
        serverInfo: options.serverInfo,
        ...(options.instructions !== undefined ? { instructions: options.instructions } : {}),
      });
    }

    case "ping":
      return reply(id, {});

    case "tools/list": {
      const { listFilter } = options;
      const visible = listFilter ? tools.filter((t) => listFilter(t.def, ctx)) : tools;
      return reply(id, {
        tools: visible.map((t) => (options.advertiseConfirm ? advertisedDef(t.def) : t.def)),
      });
    }

    case "prompts/list":
      if (!prompts) break;
      return reply(id, { prompts: prompts.map((p) => p.def) });

    case "prompts/get": {
      if (!prompts) break;
      const name = typeof params.name === "string" ? params.name : "";
      const prompt = prompts.find((p) => p.def.name === name);
      if (!prompt) return err(id, -32602, `Unknown prompt: ${name.slice(0, 64)}`);
      // Arguments are strings on the wire; anything else is dropped rather
      // than stringified, so `[object Object]` can never land in a prompt.
      const args = Object.fromEntries(
        Object.entries(objectOrEmpty(params.arguments)).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      return reply(id, {
        description: prompt.def.description,
        messages: [{ role: "user", content: { type: "text", text: prompt.render(args) } }],
      });
    }

    case "tools/call": {
      const name = typeof params.name === "string" ? params.name : "";
      const tool = tools.find((t) => t.def.name === name);
      if (!tool) return err(id, -32602, unknownToolMessage(name));
      const args = objectOrEmpty(params.arguments);
      const bytesIn = byteLen(args);
      const startedAt = new Date();

      const denial = options.authorizeCall?.(tool.def, ctx) ?? null;
      if (denial) {
        const result: McpToolResult = { content: [{ type: "text", text: denial.text }], isError: true };
        safeAudit(hooks.audit, {
          ctx,
          tool: name,
          status: "failed",
          errorCode: denial.errorCode,
          bytesIn,
          bytesOut: byteLen(result),
          startedAt,
          finishedAt: new Date(),
        });
        return reply(id, result);
      }

      // Confirmation next, before the rail and before the handler: a
      // destructive tool that declares `confirm` does nothing until the caller
      // repeats the id. Audited as `failed` — no admin refused anything.
      const expected = options.confirmValue
        ? options.confirmValue(tool.def, args)
        : tool.def.confirm && tool.def.annotations?.destructiveHint === true
          ? String(args[tool.def.confirm.arg] ?? "")
          : null;
      if (expected !== null) {
        if (args.confirm !== expected) {
          const result: McpToolResult = {
            content: [{ type: "text", text: `Confirmation required: call again with confirm set to "${expected}".` }],
            isError: true,
          };
          safeAudit(hooks.audit, {
            ctx,
            tool: name,
            status: "failed",
            errorCode: "confirmation_required",
            bytesIn,
            bytesOut: byteLen(result),
            startedAt,
            finishedAt: new Date(),
          });
          return reply(id, result);
        }
      }

      // Refusal next: admin's key.disable / identity.disable / tool.disable
      // and the per-tool ceiling all resolve here, before dispatch. A refusal
      // is a normal tool RESULT (isError, code in the text), not a JSON-RPC
      // error — JSON-RPC errors are for protocol violations, and a
      // policy-driven refusal is a per-call answer the model should read. The
      // outbox status is `refused`, so the console can tell "an admin parked
      // this" from "the tool crashed".
      // A directive read that throws fails CLOSED: the call is refused rather
      // than served or crashed out of the request — the rail could not say
      // this call is allowed, so it is not.
      let refusalCode: string | null;
      try {
        refusalCode = (await hooks.checkRefusal?.({ ctx, tool: name })) ?? null;
      } catch (e) {
        console.error(`MCP refusal check for ${name} threw:`, e);
        refusalCode = "directive_unavailable";
      }
      if (refusalCode) {
        const result: McpToolResult = {
          content: [
            {
              type: "text",
              text: options.refusalText
                ? options.refusalText(name, refusalCode)
                : `Tool ${name} refused: ${refusalCode}. Contact your workspace admin.`,
            },
          ],
          isError: true,
        };
        safeAudit(hooks.audit, {
          ctx,
          tool: name,
          status: "refused",
          errorCode: refusalCode,
          bytesIn,
          bytesOut: byteLen(result),
          startedAt,
          finishedAt: new Date(),
        });
        return reply(id, result);
      }

      try {
        const result = await tool.handler(ctx, args);
        // A handler-returned `isError` is a tool-side failure (bad args,
        // upstream refusal) — `failed`, distinct from `refused`. errorCode
        // stays a fixed token: the handler's own message is prose, and the
        // event schema forbids free text there.
        safeAudit(hooks.audit, {
          ctx,
          tool: name,
          status: result.isError ? "failed" : "succeeded",
          errorCode: result.isError ? "tool_error" : null,
          bytesIn,
          bytesOut: byteLen(result),
          startedAt,
          finishedAt: new Date(),
        });
        return reply(id, toWireResult(result));
      } catch (e) {
        // A tool failure is a RESULT, not a protocol error — the model reads
        // the text and can retry with different arguments. The raw message may
        // carry internal detail (stack-adjacent strings, driver errors), so the
        // model-facing text is generic; the full error goes to stderr for
        // operators. Deliberately thrown, caller-shaped failures already return
        // an errorResult from the handler and never reach here.
        console.error(`MCP tool ${name} threw:`, e);
        const result: McpToolResult = {
          content: [
            {
              type: "text",
              text: options.exposeThrownMessage
                ? `Tool ${name} failed: ${e instanceof Error ? e.message : String(e)}`
                : safeToolFailure(name, e),
            },
          ],
          isError: true,
        };
        safeAudit(hooks.audit, {
          ctx,
          tool: name,
          status: "failed",
          errorCode: "handler_threw",
          bytesIn,
          bytesOut: byteLen(result),
          startedAt,
          finishedAt: new Date(),
        });
        return reply(id, result);
      }
    }
  }
  return err(id, -32601, `Method not found: ${method.slice(0, 64)}`);
}

/**
 * A result as MCP puts it on the wire: text first, then any attachments as
 * embedded resources. The shared core calls it on every handler result; the
 * SDK servers (Fennec, Pulse) call it on a `fileToolResult` before returning.
 */
export function toWireResult(result: McpToolResult): Omit<McpToolResult, "attachments" | "content"> & {
  content: Array<McpTextContent | McpResourceContent>;
} {
  const { attachments, ...rest } = result;
  return attachments?.length ? { ...rest, content: [...rest.content, ...attachments] } : rest;
}

/** A definition as `advertiseConfirm` lists it: no `confirm` key, and a
 *  `confirm` property in the input schema when the tool is gated. */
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

/** The most one JSON-RPC POST may carry. */
export const MCP_MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface McpPostOptions<Auth> {
  /** The product's own auth: the verified identity, or the refusal to send. */
  authenticate: (req: Request) => Promise<Auth | Response>;
  dispatch: (body: unknown, auth: Auth) => Promise<McpRpcResponse | null>;
  /** Headers for a 200 answer (Pampas: its rate-limit headers). */
  responseHeaders?: (auth: Auth) => Record<string, string>;
}

/**
 * POST /api/mcp — Streamable HTTP transport, stateless flavour: one JSON-RPC
 * message per POST, answered with a single JSON body. No SSE — there are no
 * server-initiated messages, so GET honestly answers 405 (`mcpGetResponse`)
 * and clients stay on plain request/response. A 2026-07-28 request must also
 * pass its header check (`mcpHeaderRefusal`) and gets that revision's
 * statuses (`mcpHttpStatus`); a legacy request is answered as it always was.
 * A route that does not use this function calls those two itself.
 */
export async function serveMcpPost<Auth>(req: Request, options: McpPostOptions<Auth>): Promise<Response> {
  const auth = await options.authenticate(req);
  // A product's MCP is the codefox gateway's backend only: a refusal is the product's own,
  // with a bare `Bearer` challenge and no discovery pointer, because there is no sign-in to discover.
  if (auth instanceof Response) {
    return auth;
  }

  // Bounded before any tool schema sees it: a byte cap and the structural
  // limits (GHSA-mrhx-c7xc-m3w5). A refusal is the same Parse error as before.
  const read = await readJson(req, MCP_MAX_BODY_BYTES, { anyContentType: true });
  if (!read.ok) {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: read.error === "payload_too_large" ? 413 : 400 },
    );
  }
  const body: unknown = read.value;
  const refused = mcpHeaderRefusal(req.headers, body);
  if (refused) return Response.json(refused, { status: 400, headers: options.responseHeaders?.(auth) });

  const res = await options.dispatch(body, auth);
  // Notifications get an empty 202 per the Streamable HTTP transport.
  if (res === null) return new Response(null, { status: 202 });
  return Response.json(res, { status: mcpHttpStatus(body, res), headers: options.responseHeaders?.(auth) });
}

/** GET /api/mcp: no server-initiated stream. 405 tells the client to stay on POST. */
export function mcpGetResponse(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
