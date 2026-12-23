import { z } from "zod/v3";
import type { McpToolAnnotations, McpToolDef, McpToolResult } from "@codefox/shared/mcp/server.ts";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { errorResult, structuredResult, withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { liveAgentSession } from "@/lib/agent/session";
import { actAs } from "@/lib/auth/actor";
import type { User } from "@/lib/auth/bootstrap";
import { productRole, type ProductRole } from "@/lib/auth/roles";
import { roleWord } from "@/lib/role-words";
import { env } from "@/lib/config/env";
import { bodyProperties, isOptional, toJsonSchema, type ZodLike } from "@codefox/shared/mcp/json-schema.ts";
import { PHONE } from "@/lib/place-names";
import contract from "./mcp-contract.json";

/**
 * CC-25: every Cape MCP tool is one of Cape's own API routes, called in-process as the person the gateway named (`actAs`). The tool
 * builds the request the screen would send — path, query, JSON body, and on a live-call control the console's session
 * ref — and hands it to the route's exported handler. So the route's guard (signed in, role, same tenant), its record
 * scope (an agent's own calls and callbacks, a lead's team), its validation, its access-log rows and its engine decision
 * all run exactly as for a click. The answer is the route's own: its JSON on success, its status and code on a refusal.
 */

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type RouteHandler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;
/** A route module as imported: `import * as route from "@/app/api/…/route"`. */
export type RouteModule = Partial<Record<Method, RouteHandler>> | Record<string, unknown>;

/** Who the MCP request is: the person as read for this request, and the key ref its audit rows carry (the gateway's). */
export interface McpCtx {
  user: User;
  key: { id: string };
}

/** The four hints, all stated (the spec defaults destructive and open-world to true, so silence is hostile). */
export interface Hints {
  readOnly: boolean;
  destructive: boolean;
  idempotent: boolean;
  openWorld: boolean;
}
export const READ: Hints = { readOnly: true, destructive: false, idempotent: true, openWorld: false };
export const WRITE: Hints = { readOnly: false, destructive: false, idempotent: false, openWorld: false };
export const SET: Hints = { readOnly: false, destructive: false, idempotent: true, openWorld: false };
export const DESTROY: Hints = { readOnly: false, destructive: true, idempotent: true, openWorld: false };

export interface ToolSpec {
  name: string;
  title: string;
  /** For a model: what it does and what to call first. "Who can call it" is added from the role. */
  description: string;
  /** The screen this tool mirrors — the page whose role rule it shares (`mcp-contract.json` records both). */
  screen: string;
  route: RouteModule;
  method: Method;
  /** The route's path, with its `[param]` segments. */
  path: string;
  /** Route param name → the tool argument that fills it. */
  params?: Record<string, { arg: string; describe: string }>;
  /** Route params the tool sets itself: the last word of an address one route serves for several actions. */
  at?: Record<string, string>;
  /** Query-string arguments. */
  query?: z.ZodObject<z.ZodRawShape>;
  /** JSON body arguments: the route's own schema where it exports one. */
  body?: ZodLike;
  /** Body fields the tool sets itself (one action of a multi-action route). */
  fixed?: Record<string, unknown>;
  /** A live-call control: the console session's `agentSessionId` and `generation` go in the body (or query on a GET). */
  session?: boolean;
  /** Arguments kept for callers that already send them and never asked of a person: marked `deprecated`, so the palette leaves them off its form. */
  deprecated?: string[];
  /** A body that is not JSON (a CSV, an audio file): built from the arguments. */
  raw?: { schema: z.ZodObject<z.ZodRawShape>; build: (args: Record<string, unknown>) => { body: BodyInit; headers: Record<string, string> } };
  hints: Hints;
  /** Destructive tools: the argument the caller repeats in `confirm` (the shared echo, before the route runs). */
  confirm?: string;
  /** The route itself takes a `confirm` field (a number order): pass the echo through rather than strip it. */
  passConfirm?: boolean;
  /** Adds what the screen shows beside the route's JSON (a recording's link). Never removes anything. */
  decorate?: (data: Record<string, unknown>, args: Record<string, unknown>) => Record<string, unknown>;
  /** The route answers a file (a recording's audio): returned as the suite's file result, its bytes an embedded resource. */
  file?: true;
  /** The answer carries words from outside Cape (a transcript, a voicemail, a call note, a list row, a Fennec contact): it gets the suite's untrusted note. */
  outside?: true;
}

export interface CapeTool {
  def: McpToolDef;
  role: ProductRole | null;
  screen: string;
  outside: boolean;
  /** The route it calls: what the contract test reads the role from. */
  route: { method: Method; path: string };
  handler: (ctx: McpCtx, args: Record<string, unknown>) => Promise<McpToolResult>;
}

const RANK: Record<ProductRole, number> = { agent: 0, lead: 1, admin: 2 };
const WHO: Record<ProductRole, string> = { agent: `Anyone signed in to ${PHONE} (agent, team lead or manager)`, lead: "Team leads and managers", admin: "Managers only" };

/** The role a tool needs, as `mcp-contract.json` records it by hand: the role its route's guard asks for. A tool with no row there is refused. */
const recorded = contract as Record<string, { role?: ProductRole }>;

/** True when this user's role reaches the tool's: what her Cape screens would show her. */
export function roleReaches(user: Pick<User, "role" | "teamLead">, role: ProductRole | null): boolean {
  return role !== null && RANK[productRole(user)] >= RANK[role];
}

export function tool(spec: ToolSpec): CapeTool {
  const role = recorded[spec.name]?.role ?? null;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const { arg, describe } of Object.values(spec.params ?? {})) {
    properties[arg] = { type: "string", description: describe };
    required.push(arg);
  }
  const add = (s: ZodLike | undefined) => {
    if (!s) return;
    const b = bodyProperties(s);
    for (const [k, v] of Object.entries(b.properties)) if (!(k in (spec.fixed ?? {})) && !(spec.session && (k === "agentSessionId" || k === "generation"))) properties[k] = v;
    for (const r of b.required) if (r in properties && !required.includes(r)) required.push(r);
  };
  if (spec.query) for (const [k, v] of Object.entries(spec.query.shape)) {
    properties[k] = toJsonSchema(v);
    if (!isOptional(v)) required.push(k);
  }
  add(spec.body);
  add(spec.raw?.schema);
  for (const k of spec.deprecated ?? []) if (properties[k] && typeof properties[k] === "object") properties[k] = { ...(properties[k] as object), deprecated: true };
  if (spec.confirm) {
    properties.confirm = { type: "string", description: `Repeat the ${spec.confirm} value to confirm this action; it cannot be taken back.` };
    if (!required.includes("confirm")) required.push("confirm");
  }
  const annotations: McpToolAnnotations = { readOnlyHint: spec.hints.readOnly, destructiveHint: spec.hints.destructive,
    idempotentHint: spec.hints.idempotent, openWorldHint: spec.hints.openWorld };
  const def: McpToolDef = {
    name: spec.name, title: spec.title,
    description: `${spec.description}${spec.session ? " Acts on the live call on your open Phone page: it needs that page open in your browser and on that call." : ""} Who can call it: ${role ? WHO[role] : "nobody (not yet declared)"}.`,
    inputSchema: { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false },
    annotations,
    ...(spec.confirm ? { confirm: { arg: spec.confirm } } : {}),
  };
  return { def, role, screen: spec.screen, outside: spec.outside === true, route: { method: spec.method, path: spec.path }, handler: (ctx, args) => run(spec, ctx, args) };
}

async function run(spec: ToolSpec, ctx: McpCtx, input: Record<string, unknown>): Promise<McpToolResult> {
  const handler = (spec.route as Partial<Record<Method, RouteHandler>>)[spec.method];
  if (typeof handler !== "function") throw new Error(`route_missing_${spec.method}`);
  const args = { ...input };
  if (spec.confirm && !spec.passConfirm) delete args.confirm;
  const base = env().BASE_URL;
  const routeParams: Record<string, string> = { ...spec.at };
  let path = spec.path;
  for (const [name, { arg }] of Object.entries(spec.params ?? {})) {
    const value = args[arg];
    if (typeof value !== "string" || !value) return refusal(400, "invalid_request", `${arg} is required.`);
    routeParams[name] = value;
    path = path.replace(`[${name}]`, encodeURIComponent(value));
    delete args[arg];
  }
  const url = new URL(path, base);
  if (spec.query) for (const k of Object.keys(spec.query.shape)) {
    if (args[k] !== undefined && args[k] !== null) url.searchParams.set(k, String(args[k]));
    delete args[k];
  }
  if (spec.session) {
    const live = await liveAgentSession(ctx.user.id);
    if (!live) return refusal(409, "no_console_session", "This acts on your live call, and you have no Phone page open. Open it in your browser first.");
    if (spec.method === "GET") for (const [k, v] of Object.entries(live)) url.searchParams.set(k, String(v));
    else Object.assign(args, live);
  }
  const headers: Record<string, string> = {
    // The route's same-origin check is for a browser's cookie; this request carries none, and its key is checked.
    origin: new URL(base).origin,
    // The access log keeps the user agent: a row an MCP call wrote says so, and which key.
    "user-agent": `cape-mcp/${ctx.key.id}`,
  };
  let body: BodyInit | undefined;
  if (spec.raw) {
    const built = spec.raw.build(args);
    body = built.body;
    Object.assign(headers, built.headers);
  } else if (spec.method !== "GET" && spec.method !== "DELETE") {
    body = JSON.stringify({ ...args, ...spec.fixed });
    headers["content-type"] = "application/json";
  }
  const res = await actAs(ctx.user, () => handler(new Request(url, { method: spec.method, headers, body }), { params: Promise.resolve(routeParams) }));
  const result = spec.file && res.ok ? await fileAnswer(res) : await answer(res, ctx.user, spec.decorate && (data => spec.decorate!(data, input)));
  return spec.outside && !result.isError ? withUntrustedNote(result) : result;
}

/** A file the route served, as the suite's file result: its type and its name from the route's own headers. */
async function fileAnswer(res: Response): Promise<McpToolResult> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const fileName = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "file";
  return fileToolResult({ bytes, mimeType: res.headers.get("content-type") ?? "application/octet-stream", fileName });
}

function refusal(status: number, code: string, words: string): McpToolResult {
  return errorResult(`[${status} ${code}] ${words}`);
}

/** The route's answer as a tool result: its JSON (or CSV) on success; on a refusal, its status, code and body. */
async function answer(res: Response, user: User, decorate?: (data: Record<string, unknown>) => Record<string, unknown>): Promise<McpToolResult> {
  const text = await res.text();
  let data: unknown = undefined;
  if ((res.headers.get("content-type") ?? "").includes("json")) try { data = JSON.parse(text); } catch { /* text as is */ }
  if (res.ok) {
    let structured = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : undefined;
    if (structured && decorate) structured = decorate(structured);
    return structured ? structuredResult(structured) : { content: [{ type: "text", text: text || "{}" }] };
  }
  const code = data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string" ? (data as { code: string }).code : "refused";
  const why = res.status === 403 && code === "forbidden"
    ? ` Your level in ${PHONE} (${roleWord(productRole(user))}) cannot do this: the same refusal its own screens get.`
    : res.status === 401 ? ` The key's owner is signed out of ${PHONE} or no longer has access.` : "";
  return errorResult(`[${res.status} ${code}]${why} ${text}`.trim());
}

/** An id argument's description: what it is and which tool lists it. */
export const id = (what: string, from: string) => `The ${what} id, from ${from}.`;
