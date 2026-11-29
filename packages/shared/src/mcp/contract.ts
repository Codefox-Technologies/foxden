/**
 * The tool contract — what a connected MCP client has cached about a server.
 *
 * A client fetches `tools/list` once, when it connects, and keeps the names and
 * input schemas until it reconnects. None of our servers can tell it to
 * refetch: the transport is POST-only (GET answers 405, `server.ts`), so
 * `notifications/tools/list_changed` has no channel to travel on. What a tool
 * DOES is never cached — every call runs on the server — so a deploy reaches
 * every open session for free, provided the cached list stays callable:
 *
 *   1. never rename or remove a tool (keep the old name, route it to the new code);
 *   2. only add to an input schema (a new parameter is optional, an old one stays);
 *   3. say what must reach the model in the tool RESULT, which is never cached;
 *   4. answer an unknown name with `unknownToolMessage`, which says how to refresh.
 *
 * Rules 1 and 2 are enforced here. Each server commits the contract it has
 * shipped (`mcp-contract.json`, beside its tools) and a test in the product
 * diffs the live `tools/list` against it: `contractBreaks` fails the build on a
 * change an open session would trip over, `contractGaps` on a tool or parameter
 * that is not yet recorded (so it is guarded from the next PR on). Re-record
 * with `UPDATE_MCP_CONTRACT=1`, which writes only when nothing breaks — a
 * deliberate break is a hand edit to the JSON, and shows up in review as one.
 *
 * Top-level parameters only: a nested field changing shape is not caught.
 * Pure, no imports — Pulse's API reaches it through its packages/shared symlink.
 */

/** One tool as `tools/list` puts it on the wire (only what the contract reads). */
export interface ListedTool {
  name: string;
  inputSchema?: Record<string, unknown>;
}

export interface ToolContractEntry {
  /** Every top-level parameter, sorted. */
  params: string[];
  /** The ones a caller must send, sorted. */
  required: string[];
}

/** Tool name → its entry, keys sorted so the JSON diffs cleanly. */
export type ToolContract = Record<string, ToolContractEntry>;

export function contractOf(tools: readonly ListedTool[]): ToolContract {
  const out: ToolContract = {};
  for (const t of [...tools].sort((a, b) => a.name.localeCompare(b.name))) {
    const { properties, required } = t.inputSchema ?? {};
    out[t.name] = {
      params: Object.keys(typeof properties === "object" && properties !== null ? properties : {}).sort(),
      required: (Array.isArray(required) ? required.map(String) : []).sort(),
    };
  }
  return out;
}

/** What an already-connected client would trip over. Empty means safe to ship. */
export function contractBreaks(recorded: ToolContract, current: ToolContract): string[] {
  const out: string[] = [];
  for (const [name, was] of Object.entries(recorded)) {
    const now = current[name];
    if (!now) {
      out.push(`${name}: tool removed or renamed (keep the old name and route it to the new code)`);
      continue;
    }
    for (const p of was.params) {
      if (!now.params.includes(p)) out.push(`${name}: parameter "${p}" removed (old clients still send it)`);
    }
    for (const p of now.required) {
      if (!was.required.includes(p)) out.push(`${name}: parameter "${p}" is now required (old clients omit it)`);
    }
  }
  return out;
}

/** Safe changes the recorded contract does not know about yet. */
export function contractGaps(recorded: ToolContract, current: ToolContract): string[] {
  const out: string[] = [];
  for (const [name, now] of Object.entries(current)) {
    const was = recorded[name];
    if (!was) {
      out.push(`${name}: new tool`);
      continue;
    }
    for (const p of now.params) if (!was.params.includes(p)) out.push(`${name}: new parameter "${p}"`);
    for (const p of was.required) if (!now.required.includes(p)) out.push(`${name}: "${p}" is now optional`);
  }
  return out;
}

/** The committed file's exact bytes, so a re-record diffs only what changed. */
export function formatContract(contract: ToolContract): string {
  return `${JSON.stringify(contract, null, 2)}\n`;
}

/** How a contract test tells a developer to re-record. */
export const RECORD_HINT = "re-record with UPDATE_MCP_CONTRACT=1 and commit mcp-contract.json";

/**
 * The model-facing answer to a name the server does not have. The usual cause
 * is a tool list cached before a deploy, so it says how to refresh one.
 */
export function unknownToolMessage(name: string): string {
  return (
    `Unknown tool: ${name.slice(0, 64)}. This server's tools may have changed since the session connected; ` +
    "reconnect the MCP server (or start a new session) to refresh the tool list."
  );
}

type CallHandler = (request: { params: { name: string } }, extra: unknown) => Promise<unknown>;

/**
 * Rule 4 for a server built on the official SDK's `McpServer` (Fennec, Pulse),
 * whose own answer to an unregistered name is "Tool x not found". Call it once
 * every tool is registered. The SDK has no hook for this, so it reaches two
 * private fields; if an upgrade renames them it does nothing (the server keeps
 * the SDK's answer rather than failing to start) and the product's test of the
 * message fails instead. Typed structurally: this package does not depend on
 * the SDK.
 */
export function answerUnknownTools(server: object): void {
  const tools = (server as { _registeredTools?: Record<string, unknown> })._registeredTools;
  const handlers = (server as { server?: { _requestHandlers?: Map<string, CallHandler> } }).server?._requestHandlers;
  const call = handlers?.get("tools/call");
  if (!tools || !handlers || !call) return;
  handlers.set("tools/call", (request, extra) =>
    Object.hasOwn(tools, request.params.name)
      ? call(request, extra)
      : Promise.resolve({ content: [{ type: "text", text: unknownToolMessage(request.params.name) }], isError: true }),
  );
}
