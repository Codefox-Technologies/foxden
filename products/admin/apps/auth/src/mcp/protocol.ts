import type { McpCaller } from "@/modules/mcp-keys/service";
import {
  handleToolRequest,
  type McpAuditCall,
  type McpResourceContent,
  type McpToolAnnotations,
  type ToolResponse,
} from "@codefox/shared/mcp/server.ts";
import { ADMIN_GONE } from "./gone";

/**
 * Admin's console tools, served in-process to the gateway as `admin_*`. The dispatch, errors and confirm order
 * are the shared core's (`@codefox/shared/mcp/server.ts`); here are the access rule (writes need
 * `management:owner`) and the hooks. Pure: no db, no fetch, no env.
 */




const MCP_SERVER_INFO = {
  name: "codefox-admin",
  title: "Foxden Admin: people and per-app access",
  version: "1.0.0",
};

/** What a model otherwise learns only by being refused. */
export const MCP_INSTRUCTIONS =
  "Foxden Admin: the suite's people and per-app access. Ids: people are " +
  "idn_… (an email address works wherever a person's identityId is asked for), MCP keys mck_… (list_mcp_keys). A grant's role is the target app's own word (grant_app lists each " +
  "app's vocabulary); recall is Arctic. Writes need management:owner; a member sees reads " +
  "only. A tool that takes something away asks you to repeat a value in confirm; the refusal " +
  "names it. After giving access, check_access says whether the person gets in, and why not. management grants cannot be changed here, by design.";

interface McpToolDef {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * Advisory, never a security boundary: the boundary is `McpTool.write` plus the `management:owner` check.
   * Never set by hand: the constructors derive them from the same flag.
   */
  annotations?: McpToolAnnotations;
}

export interface McpToolResult {
  content: { type: "text"; text: string }[];
  attachments?: McpResourceContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

type McpToolHandler = (
  caller: McpCaller,
  args: Record<string, unknown>,
) => Promise<McpToolResult>;

export interface McpTool {
  def: McpToolDef;
  /** Gated on `management:owner`. */
  write: boolean;
  /** A write a `member` may call, because the service scopes it to the caller's own rows. */
  selfService?: boolean;
  /**
   * `expect` returns the value the caller must echo in `confirm`, or `null` when this call takes nothing away.
   * Checked before the directive read and the handler.
   */
  confirm?: { arg: string; expect: (args: Record<string, unknown>) => string | null };
  /**
   * A refusal no role decides: the demo's visitor is an Owner and still may not change what the demo keeps off.
   * Checked after the confirm gate and the directive read, before `onWrite`. Injected, so this file stays pure.
   */
  refuseFor?: (caller: McpCaller) => { code: string; text: string } | null;
  handler: McpToolHandler;
}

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
 * Returns the JSON-RPC response, or `null` for a notification (HTTP 202).
 * - `onEnforce` runs before EVERY call; a RefusalCode stops it, and a hook that throws refuses with
 * `directive_unavailable` (fail closed).
 * - `onWrite` runs before a WRITE and owns the channel audit row (`mcp.tool_invoked`).
 * - `onCallCompleted` runs after every call, refused ones too. Best-effort: it must never fail the tool
 * response.
 */
interface CallCompletion {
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
): Promise<ToolResponse> {
  // A caller may pass a bare `onWrite` or the whole options object.
  const options: McpHandleOptions =
    typeof onWriteOrOptions === "function"
      ? { onWrite: onWriteOrOptions }
      : (onWriteOrOptions ?? {});
  const { onEnforce, onWrite, onCallCompleted } = options;

  // One message is at most one tool call, so this state is that call's.
  const byDef = new Map(tools.map((t) => [t.def, t]));
  const byName = (name: string) => tools.find((t) => t.def.name === name)!;
  let event: Parameters<McpAuditCall<McpCaller>>[0] | null = null;
  let denied = false;
  let writeRefusal: string | null = null;
  let toolRefusal: string | null = null;
  let writeThrew: { error: unknown } | null = null;
  // Measured before anything runs.
  const args = callArgs(body);
  const bytesIn = safeByteLength(args);

  const response = await handleToolRequest(body, caller, tools, {
    serverInfo: MCP_SERVER_INFO,
    instructions: MCP_INSTRUCTIONS,
    gone: ADMIN_GONE,
    // A `member` is shown only what a `member` can call, or the model keeps trying what is refused.
    listFilter: (def) => callable(byDef.get(def)!, caller),
    // A call the caller's role could not make is not timed or recorded.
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
    // Before the directive read and the handler: a model acting on a poisoned instruction has to name the thing it
    // destroys.
    confirmValue: (def, args) => {
      const tool = byDef.get(def)!;
      return tool.def.annotations?.destructiveHint && tool.confirm ? tool.confirm.expect(args) : null;
    },
    refusalText: (_name, code) => toolRefusal ?? writeRefusal ?? `Refused: ${code}`,
    exposeThrownMessage: true,
    hooks: {
      // Enforcement first, for reads too, and it fails CLOSED. Then `onWrite`, for writes only, so a
      // directive-refused write is recorded once.
      checkRefusal: async ({ tool: name }) => {
        const tool = byName(name);
        if (onEnforce) {
          const code = await onEnforce(tool, args).catch(() => "directive_unavailable");
          if (code) return code;
        }
        // Before the channel's audit row: nothing was invoked.
        const refused = tool.refuseFor?.(caller) ?? null;
        if (refused) {
          toolRefusal = refused.text;
          return refused.code;
        }
        if (tool.write && onWrite) {
          try {
            writeRefusal = await onWrite(tool, args);
          } catch (error) {
            // Thrown again after the core returns: a write hook that throws fails the request and is not folded into a
            // refusal.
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
    // A handler that answered, even with `isError`, is `succeeded`; one that threw is `tool_threw`.
    const answered = e.status === "succeeded" || e.errorCode === "tool_error";
    await onCallCompleted({
      tool: byName(e.tool),
      args,
      status: answered ? "succeeded" : e.status,
      errorCode: answered ? null : e.errorCode === "handler_threw" ? "tool_threw" : e.errorCode,
      startedAt: e.startedAt.toISOString(),
      finishedAt: e.finishedAt.toISOString(),
      bytesIn,
      bytesOut: answered ? safeByteLength(response.result) : 0,
    }).catch(() => {});
  }
  return response;
}

function callArgs(body: unknown): Record<string, unknown> {
  const obj = (v: unknown) => (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return obj(obj(obj(body).params).arguments);
}

/** Bounded, to avoid a runaway `JSON.stringify` on a giant response. Only the size is kept, never the payload. */
function safeByteLength(value: unknown): number {
  try {
    return Math.min(JSON.stringify(value ?? null).length, 10_000_000);
  } catch {
    return 0;
  }
}
