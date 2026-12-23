import { problem } from "@codefox/shared/http/problems.ts";
import { callTool, fileTool, WAITS_CODE } from "./call";
import { FILE_TOOL_NAMES, FILE_TOOLS, FILE_URI_PREFIX } from "./files";
import { leftOutOfReadOnly } from "./gateway-tools";
import { collect, listFailureExplanation, listUpstream } from "./listing";
import { productName, routeName, SUITE_PRODUCTS } from "./names";
import { filterAllows } from "./toolsets";
import type { CallRecord, GatewayDeps } from "./types";

/**
 * The suite's public API: one address and one key for every app, `POST /api/v1/<app>/<operation>` with the arguments as
 * JSON. An operation is a tool of the gateway, and a call takes `callTool`'s whole path (what the key's agent holds in
 * that app, an Owner's rules, the wait for a person before anything leaves the company, the record), so the API can do
 * nothing the gateway would not. This file is only the translation: an HTTP status and one JSON body for each answer.
 */

/** The gateway's own operations the API serves, under the app name `foxden`: a file in, a file out, what waits. */
export const FOXDEN = "foxden";
const LIST_WAITING = "foxden_list_waiting";
const OPERATION = /^[a-z][a-z0-9_]{0,63}$/;

/** The gateway's name for `<app>/<operation>`, or null when there can be no such operation. */
export function operationName(app: string, operation: string): string | null {
  if (!OPERATION.test(operation)) return null;
  const name = `${app}_${operation}`;
  if (app === FOXDEN) return FILE_TOOL_NAMES.has(name) || name === LIST_WAITING ? name : null;
  return routeName(name) ? name : null;
}

/** The apps an address may name. */
export const apiApps = (): string[] => [...SUITE_PRODUCTS.map((p) => p.prefix), FOXDEN];

/** The one answer to an address that names no operation, or none this key reaches. */
export const noSuchOperation = (headers: Record<string, string>): Response =>
  problem(404, "Not found", `There is no such operation for this key. The address is /api/v1/<app>/<operation>, with app one of ${apiApps().join(", ")}; GET /api/v1/openapi.json lists what this key can do.`, headers, { code: "no_such_operation" });

const READ_ONLY_KEY = "An Owner limited this key to reading, and this operation is not known to only read.";
const TITLES: Record<number, string> = {
  403: "Forbidden", 409: "Conflict", 422: "Refused by the app", 429: "Too many requests",
  502: "The app could not answer", 503: "Service unavailable", 504: "The app did not answer in time",
};

/** The status and the stable `code` for a call that was not made, or that failed, by the call record's own code. */
function failureOf(record: CallRecord): { status: number; code: string } {
  const code = record.errorCode;
  if (record.outcome === "refused") {
    if (code === "file_handle") return { status: 422, code: "file_not_found" };
    if (code === "too_many_waiting") return { status: 429, code };
    if (code === "directive_unavailable" || code === "mint_failed") return { status: 503, code };
    return { status: 403, code: code ?? "refused" };
  }
  switch (code) {
    case "confirmation_required": return { status: 409, code };
    case "gateway_error": return { status: 503, code };
    case "upstream_429": return { status: 429, code: "app_rate_limited" };
    case "upstream_401":
    case "upstream_403": return { status: 403, code: "app_refused_access" };
    case "upstream_timeout": return { status: 504, code: "app_timeout" };
    case "upstream_unreachable":
    case "upstream_http":
    case "upstream_bad_response": return { status: 502, code: "app_unavailable" };
    default: return { status: 422, code: "refused_by_app" };
  }
}

interface ToolResult {
  isError?: unknown;
  structuredContent?: unknown;
  content?: Array<{ type?: unknown; text?: unknown; uri?: unknown }>;
}

const textsOf = (r: ToolResult | null): string[] => (Array.isArray(r?.content) ? r.content : []).flatMap((c) => (typeof c?.text === "string" ? [c.text] : []));

/** An answer as JSON: what the tool said as data, else its first text when that is JSON, else `{ text }`. A file it returned is named by id. */
export function bodyOf(result: unknown): unknown {
  const r = result as ToolResult | null;
  const texts = textsOf(r);
  let body: unknown = r?.structuredContent;
  if (typeof body !== "object" || body === null) {
    try {
      body = JSON.parse(texts[0] ?? "");
    } catch {
      body = undefined;
    }
    if (typeof body !== "object" || body === null) body = { text: texts.join("\n") };
  }
  const files = (Array.isArray(r?.content) ? r.content : []).flatMap((c) =>
    c?.type === "resource_link" && typeof c.uri === "string" && c.uri.startsWith(FILE_URI_PREFIX) ? [c.uri.slice(FILE_URI_PREFIX.length)] : []);
  if (!files.length || Array.isArray(body)) return body;
  return { foxden_file_id: files[0], ...(files.length > 1 ? { foxden_file_ids: files } : {}), ...(body as object) };
}

export interface ApiAnswer {
  response: Response;
  /** The call may have been made although no answer came: a repeat of it must not make it again. */
  mayHaveRun: boolean;
}

/** One operation, by the gateway's name for it (`operationName`). */
export async function runOperation(name: string, args: Record<string, unknown>, deps: GatewayDeps, headers: Record<string, string> = {}, now: () => number = Date.now): Promise<ApiAnswer> {
  const say = (body: unknown, status = 200): ApiAnswer => ({ response: Response.json(body, { status, headers }), mayHaveRun: false });
  if (name === LIST_WAITING) return say({ waiting: (await deps.waiting?.list()) ?? [] });

  const limited = (code: string, detail: string): ApiAnswer => ({ response: problem(403, TITLES[403]!, detail, headers, { code }), mayHaveRun: false });
  const route = routeName(name);
  if (route && !filterAllows(deps.filter, route.product.prefix)) return limited("app_not_on_key", `An Owner limited this key to other apps than ${productName(route.product.app)}.`);
  if (deps.filter?.readOnly && leftOutOfReadOnly(name)) return limited("read_only_key", READ_ONLY_KEY);

  let record: CallRecord | null = null;
  const watched: GatewayDeps = {
    ...deps,
    onCall: async (r) => {
      record = r;
      await deps.onCall?.(r);
    },
  };
  const result = (await (FILE_TOOL_NAMES.has(name) ? fileTool : callTool)(name, args, watched, now)) as ToolResult | null;
  const made = record as CallRecord | null;
  if (made?.errorCode === WAITS_CODE) return say(result?.structuredContent, 202);
  if (result?.isError !== true) return say(bodyOf(result));

  if (made?.errorCode === "read_only_connection") return limited("read_only_key", READ_ONLY_KEY);
  if (!made) return { response: noSuchOperation(headers), mayHaveRun: false };
  const { status, code } = failureOf(made);
  // An app says "no such tool" in its own words, as it says no to anything else; its list tells the two apart.
  if (code === "refused_by_app" && !(await isListed(name, deps, now()))) return { response: noSuchOperation(headers), mayHaveRun: false };
  const uncertain = made.mayHaveRun === true;
  return {
    response: problem(status, TITLES[status] ?? "Error", textsOf(result).join("\n") || undefined, headers, { code, ...(uncertain ? { may_have_run: true } : {}) }),
    mayHaveRun: uncertain,
  };
}

/** Whether the app lists this operation for this caller. Unknown counts as yes: a refusal then stays the app's own. */
async function isListed(name: string, deps: GatewayDeps, now: number): Promise<boolean> {
  const route = routeName(name);
  if (!route) return true;
  const reach = await deps.reach();
  if (route.product.app === "management") {
    const tools = await reach.admin?.list().catch(() => null);
    return !tools || tools.some((t) => t.name === route.tool);
  }
  const upstream = reach.upstreams.find((u) => u.app === route.product.app);
  const listed = upstream ? await listUpstream(upstream, deps, now) : null;
  return !listed?.ok || listed.tools.some((t) => t.name === route.tool);
}


const problemSchema = {
  type: "object",
  properties: { type: { type: "string" }, title: { type: "string" }, status: { type: "integer" }, detail: { type: "string" }, code: { type: "string" }, may_have_run: { type: "boolean" } },
  required: ["title", "status", "code"],
};

/** The OpenAPI 3.1 document of what this key can do, made from the apps' live lists. `app` keeps it to one. */
export async function describeApi(deps: GatewayDeps, origin: string, app: string | null, now = Date.now()): Promise<unknown> {
  const { tools, failures } = await collect(deps, now, app ? new Set([app]) : undefined);
  const own = !app || app === FOXDEN ? FILE_TOOLS.filter((t) => !(deps.filter?.readOnly && leftOutOfReadOnly(t.name))) : [];
  const operation = (name: string, tool: { title?: unknown; description?: unknown; inputSchema?: unknown }) => {
    const cut = name.indexOf("_");
    const [prefix, operationId] = [name.slice(0, cut), name.slice(cut + 1)];
    return [`/${prefix}/${operationId}`, {
      post: {
        operationId: name,
        tags: [prefix],
        ...(typeof tool.title === "string" ? { summary: tool.title } : {}),
        ...(typeof tool.description === "string" ? { description: tool.description } : {}),
        parameters: [{ $ref: "#/components/parameters/IdempotencyKey" }],
        requestBody: { content: { "application/json": { schema: tool.inputSchema ?? { type: "object" } } } },
        responses: { 200: { description: "Done" }, 202: { description: "It reaches somebody outside the company, so it waits for a person. Nothing was sent." }, default: { $ref: "#/components/responses/Problem" } },
      },
    }] as const;
  };
  const missing = failures.map((f) => listFailureExplanation(f.app, f.outcome));
  return {
    openapi: "3.1.0",
    info: { title: "Foxden", version: "1", ...(missing.length ? { description: `Left out for now: ${missing.join(" ")}` } : {}) },
    servers: [{ url: `${origin}/api/v1` }],
    security: [{ key: [] }],
    tags: SUITE_PRODUCTS.filter((p) => tools.some((t) => t.name.startsWith(`${p.prefix}_`))).map((p) => ({ name: p.prefix, description: productName(p.app) })),
    paths: Object.fromEntries([...tools, ...own].map((t) => operation(t.name, t))),
    components: {
      securitySchemes: { key: { type: "http", scheme: "bearer", description: "An agent's key, made by an Owner on the agent's page in Admin" } },
      parameters: { IdempotencyKey: { name: "Idempotency-Key", in: "header", schema: { type: "string" }, description: "The same request sent again within a day under the same key is done once" } },
      responses: { Problem: { description: "Not done", content: { "application/problem+json": { schema: problemSchema } } } },
    },
  };
}
