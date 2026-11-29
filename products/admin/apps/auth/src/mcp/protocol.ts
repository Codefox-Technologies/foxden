import type { McpCaller } from "@/modules/mcp-keys/service";
import {
  handleMcpMessage as handleSharedMcpMessage,
  LATEST_PROTOCOL_VERSION,
  type McpAuditCall,
  type McpResourceContent,
  type McpRpcResponse,
  type McpToolAnnotations,
} from "@codefox/shared/mcp/server.ts";

/**
 * MCP protocol for `POST /api/mcp` — Admin's half of it.
 *
 * The JSON-RPC surface itself (envelope checks, method dispatch, error codes,
 * the confirm → refusal → handler order) is the suite's one copy,
 * `@codefox/shared/mcp/server.ts`, which Corsac, Pampas and Arctic run on too.
 * What stays here is what is Admin's: the server info, the tool shape (a
 * `write` flag and a confirm gate beside the def), the one access rule
 * (writes need `management:owner`), and the three-hook contract below, which
 * `admin-hooks.ts` and the `foxden` gateway's in-process path depend on.
 * `handleMcpMessage` translates that contract onto the shared core's options,
 * so what a client sees — tools/list, every error, every refusal text — and
 * what the hooks are called with are exactly what Admin's own copy produced.
 *
 * Pure: no db, no fetch, no env. Identity arrives as the resolved caller and
 * the tools arrive injected, which is what makes this unit-testable with no
 * database and keeps every access rule in `tools.ts`.
 */

export { LATEST_PROTOCOL_VERSION };
export type { McpToolAnnotations };

export const MCP_SERVER_INFO = {
  name: "codefox-admin",
  title: "Foxden Admin: identities, organizations and per-app access",
  version: "1.0.0",
};

/**
 * What a model needs before its first call, and otherwise learns only by
 * being refused: the id trail, the confirm echo, who may write, and the one
 * thing this server will not do.
 */
export const MCP_INSTRUCTIONS =
  "Foxden Admin: the suite's people, organizations and per-app access. Ids: people are " +
  "idn_… (list_people, filter by email), organizations org_… (list_organizations), MCP keys " +
  "mck_… (list_mcp_keys). A grant's role is the target app's own word (grant_app lists each " +
  "app's vocabulary); recall is Arctic. Writes need management:owner; a member sees reads " +
  "only. A tool that takes something away asks you to repeat a value in confirm; the refusal " +
  "names it. management grants cannot be changed here, by design.";

export interface McpToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Behavioural hints (2025-03-26 spec). Advisory, never a security boundary —
   * the real boundary is `McpTool.write` plus the `management:owner` grant
   * check below, and that does not move because a client ignores a hint. These
   * exist so a client knows what to confirm with the administrator first.
   *
   * Nothing sets these by hand: the `read` / `write` / `destructiveWrite`
   * helpers in tools.ts derive them from the same flag the authorization check
   * uses, so the hint and the gate cannot disagree.
   */
  annotations?: McpToolAnnotations;
}

export interface McpToolResult {
  content: { type: "text"; text: string }[];
  /** A file the result carries (`fileToolResult`): the shared core writes it after the text blocks. */
  attachments?: McpResourceContent[];
  /** The same payload as an object, for the clients that read it (`fileToolResult` sets it). */
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export type McpToolHandler = (
  caller: McpCaller,
  args: Record<string, unknown>,
) => Promise<McpToolResult>;

export interface McpTool {
  def: McpToolDef;
  /** `true` for anything that changes state — gated on `management:owner`. */
  write: boolean;
  /**
   * A write a `member` may call because the service scopes it to the caller's
   * own rows (revoking your own MCP key). Everything else that writes stays
   * owner-only.
   */
  selfService?: boolean;
  /**
   * The confirm gate for a destructive tool: `expect` returns the value the
   * caller must echo in `confirm`, or `null` when this particular call takes
   * nothing away (reinstating, say). Checked in `tools/call` before the
   * directive read and before the handler.
   */
  confirm?: { arg: string; expect: (args: Record<string, unknown>) => string | null };
  /**
   * A refusal for this caller that no role decides: the playground's demo visitor is an Owner and still may
   * not change what the demo keeps off. Returns the code and the text to answer with, or `null`. Injected by
   * `tools.ts`, so this file stays pure. Checked in `tools/call` after the confirm gate and the directive
   * read, before `onWrite` and the handler; the tool stays listed, and every call is refused.
   */
  refuseFor?: (caller: McpCaller) => { code: string; text: string } | null;
  handler: McpToolHandler;
}

/** Whether `caller` may see and call `tool` at all. */
const callable = (tool: McpTool, caller: McpCaller) =>
  !tool.write || tool.selfService === true || caller.role === "owner";

export type McpToolset = McpTool[];

/** A refusal the model should read and act on, not a transport fault. */
export const toolError = (text: string): McpToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

export const toolText = (value: unknown): McpToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
});

/**
 * Handle one decoded POST body. Returns the JSON-RPC response to send with 200,
 * or `null` when the message was a notification (HTTP 202, empty body).
 *
 * Three hooks, all optional:
 *
 * - `onEnforce` runs before EVERY tool call (read and write). Returning a
 *   RefusalCode short-circuits: the tool never runs, `onCallCompleted` is
 *   invoked with `status: "refused"`, and the model gets a toolError. This is
 *   where the fleet-wide MCP directive check lives (`shouldRefuseMcpCall`).
 *   A hook that throws refuses with `directive_unavailable` (fail closed).
 * - `onWrite` runs before a WRITE tool. This is the older hook and still exists
 *   because it also owns the channel audit row (`mcp.tool_invoked`), which is
 *   about writes only.
 * - `onCallCompleted` runs after every tool call — succeeded, failed OR
 *   refused — with timing. This is where the fleet-wide MCP call event is
 *   appended. Best-effort: an event write must never fail the tool response.
 */
export interface CallCompletion {
  tool: McpTool;
  args: Record<string, unknown>;
  status: "succeeded" | "failed" | "refused";
  errorCode: string | null;
  startedAt: string;
  finishedAt: string;
  bytesIn: number;
  bytesOut: number;
}

export interface McpHandleOptions {
  onEnforce?: (tool: McpTool, args: Record<string, unknown>) => Promise<string | null>;
  onWrite?: (tool: McpTool, args: Record<string, unknown>) => Promise<string | null>;
  onCallCompleted?: (completion: CallCompletion) => Promise<void>;
}

export async function handleMcpMessage(
  body: unknown,
  caller: McpCaller,
  tools: McpToolset,
  onWriteOrOptions?:
    | ((tool: McpTool, args: Record<string, unknown>) => Promise<string | null>)
    | McpHandleOptions,
): Promise<McpRpcResponse | null> {
  // Two-shape param preserves the pre-2026-08-25 call sites — every caller
  // that passed a bare `onWrite` still works, and the route handler that
  // wants full enforcement passes the options object.
  const options: McpHandleOptions =
    typeof onWriteOrOptions === "function"
      ? { onWrite: onWriteOrOptions }
      : (onWriteOrOptions ?? {});
  const { onEnforce, onWrite, onCallCompleted } = options;

  // One message is at most one tool call, so this invocation's state is that
  // call's: which tool, what the shared core's audit event said, and the two
  // outcomes Admin reports differently from the core's defaults.
  const byDef = new Map(tools.map((t) => [t.def, t]));
  const byName = (name: string) => tools.find((t) => t.def.name === name)!;
  let event: Parameters<McpAuditCall<McpCaller>>[0] | null = null;
  let denied = false;
  let writeRefusal: string | null = null;
  let toolRefusal: string | null = null;
  let writeThrew: { error: unknown } | null = null;
  // Measured before anything runs, as Admin always measured it.
  const args = callArgs(body);
  const bytesIn = safeByteLength(args);

  const response = await handleSharedMcpMessage(body, caller, tools, {
    serverInfo: MCP_SERVER_INFO,
    instructions: MCP_INSTRUCTIONS,
    // A `member` is shown only what a `member` can call. Listing tools that
    // every call would refuse trains the model to keep trying them.
    listFilter: (def) => callable(byDef.get(def)!, caller),
    // Refused before anything is timed or recorded: Admin never logged a call
    // the caller's role could not make.
    authorizeCall: (def) => {
      if (callable(byDef.get(def)!, caller)) return null;
      denied = true;
      return {
        text:
          `${def.name} changes access and needs management:owner. You hold management:${caller.role}, ` +
          `which can read everything here and change nothing.`,
        errorCode: "owner_required",
      };
    },
    // The confirm gate, before the directive read and the handler: a model
    // acting on a poisoned instruction has to name the thing it destroys.
    confirmValue: (def, args) => {
      const tool = byDef.get(def)!;
      return tool.def.annotations?.destructiveHint && tool.confirm ? tool.confirm.expect(args) : null;
    },
    refusalText: (_name, code) => toolRefusal ?? writeRefusal ?? `Refused: ${code}`,
    exposeThrownMessage: true,
    hooks: {
      // Enforcement first — the directive check applies to reads too. Fails
      // CLOSED: a directive read that throws is a refusal. Then `onWrite`, for
      // writes only, so a directive-refused write is recorded once, not twice.
      checkRefusal: async ({ tool: name }) => {
        const tool = byName(name);
        if (onEnforce) {
          const code = await onEnforce(tool, args).catch(() => "directive_unavailable");
          if (code) return code;
        }
        // The tool's own refusal for this caller, before the channel's audit row: nothing was invoked.
        const refused = tool.refuseFor?.(caller) ?? null;
        if (refused) {
          toolRefusal = refused.text;
          return refused.code;
        }
        if (tool.write && onWrite) {
          try {
            writeRefusal = await onWrite(tool, args);
          } catch (error) {
            // Re-thrown below, after the core returns: a write hook that
            // throws fails the request, as it always has, rather than being
            // folded into a refusal.
            writeThrew = { error };
            return "write_hook_threw";
          }
          if (writeRefusal) return "write_hook_refused";
        }
        return null;
      },
      audit: (e) => {
        event = e;
      },
    },
  });

  if (writeThrew) throw (writeThrew as { error: unknown }).error;
  const e = event as Parameters<McpAuditCall<McpCaller>>[0] | null;
  if (e && !denied && onCallCompleted) {
    // Admin's vocabulary: a handler that answered — even with `isError` — is
    // `succeeded`; one that threw is `tool_threw`; and only a handler's own
    // answer is measured on the way out.
    const answered = e.status === "succeeded" || e.errorCode === "tool_error";
    await onCallCompleted({
      tool: byName(e.tool),
      args,
      status: answered ? "succeeded" : e.status,
      errorCode: answered ? null : e.errorCode === "handler_threw" ? "tool_threw" : e.errorCode,
      startedAt: e.startedAt.toISOString(),
      finishedAt: e.finishedAt.toISOString(),
      bytesIn,
      bytesOut: answered ? safeByteLength(response?.result) : 0,
    }).catch(() => {});
  }
  return response;
}

/** A tools/call's arguments, read as the shared core reads them. */
function callArgs(body: unknown): Record<string, unknown> {
  const obj = (v: unknown) => (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return obj(obj(obj(body).params).arguments);
}

/**
 * A byte-length estimate for a tool's argument bag or result. Bounded to
 * avoid a runaway `JSON.stringify` on a giant response — the exact number is
 * an anomaly signal on the dashboard, not the payload itself.
 */
function safeByteLength(value: unknown): number {
  try {
    return Math.min(JSON.stringify(value ?? null).length, 10_000_000);
  } catch {
    return 0;
  }
}
