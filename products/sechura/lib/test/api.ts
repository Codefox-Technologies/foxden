import type { Actor, CredentialScope } from "@/lib/access/actor";
import { mintApiKey } from "@/lib/auth/api-keys";
import { withCommandTx } from "@/lib/db/tx";
import type { Seed } from "./factories";
import * as remindersRoute from "@/app/api/v1/reminders/route";
import * as workspaceRoute from "@/app/api/v1/workspace/route";
import * as recordsRoute from "@/app/api/v1/records/route";
import * as queryRoute from "@/app/api/v1/records/query/route";
import * as recordRoute from "@/app/api/v1/records/[id]/route";
import * as moveRoute from "@/app/api/v1/records/[id]/move/route";
import * as linksRoute from "@/app/api/v1/records/[id]/links/route";
import * as commentsRoute from "@/app/api/v1/records/[id]/comments/route";
import * as archiveRoute from "@/app/api/v1/records/[id]/archive/route";
import * as restoreRoute from "@/app/api/v1/records/[id]/restore/route";
import { POST as gatewayPost } from "@/app/api/suite/tools/route";
import { authenticate, readBody } from "@/lib/api/gate";
import { handleMcpMessage } from "@/lib/mcp/server";
import { sechuraMcpHooks } from "@/lib/mcp/directives";
import { TOOLS } from "@/lib/mcp/tools";
import { looksLikeSuiteToken } from "@codefox/shared/mcp/suite-token.ts";
import * as viewsRoute from "@/app/api/v1/boards/[board]/views/route";
import * as dashboardsRoute from "@/app/api/v1/dashboards/route";
import * as recordDocumentsRoute from "@/app/api/v1/records/[id]/documents/route";
import * as documentRoute from "@/app/api/v1/documents/[id]/route";
import * as documentTemplatesRoute from "@/app/api/v1/document-templates/route";
import * as documentTemplateRoute from "@/app/api/v1/document-templates/[id]/route";
import * as documentTemplateVersionsRoute from "@/app/api/v1/document-templates/[id]/versions/route";
import * as slaQueueRoute from "@/app/api/v1/sla/queue/route";
import * as recordSlaRoute from "@/app/api/v1/records/[id]/sla/route";
import * as calendarsRoute from "@/app/api/v1/calendars/route";
import * as slaPoliciesRoute from "@/app/api/v1/sla-policies/route";
import * as recurrenceRulesRoute from "@/app/api/v1/recurrence-rules/route";
import * as approvalPoliciesRoute from "@/app/api/v1/approval-policies/route";

/**
 * They call the real route handlers with real Requests, so the gate, body cap and error mapping are all on
 * the path.
 */
export async function keyFor(seed: Seed, who: Actor, scope: CredentialScope = "readwrite"): Promise<string> {
  const k = await withCommandTx((tx) => mintApiKey(tx, seed.system, { label: "test", scope, principalId: who.principal.id }));
  return k.key;
}

type Handler = (req: Request, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Mod = Record<string, unknown>;

const ROUTES: Array<[RegExp, Mod]> = [
  [/^\/api\/v1\/reminders$/, remindersRoute],
  [/^\/api\/v1\/workspace$/, workspaceRoute],
  [/^\/api\/v1\/records$/, recordsRoute],
  [/^\/api\/v1\/records\/query$/, queryRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)$/, recordRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/move$/, moveRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/links$/, linksRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/comments$/, commentsRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/archive$/, archiveRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/restore$/, restoreRoute],
  [/^\/api\/v1\/boards\/(?<board>[^/]+)\/views$/, viewsRoute],
  [/^\/api\/v1\/dashboards$/, dashboardsRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/documents$/, recordDocumentsRoute],
  [/^\/api\/v1\/documents\/(?<id>[^/]+)$/, documentRoute],
  [/^\/api\/v1\/document-templates$/, documentTemplatesRoute],
  [/^\/api\/v1\/document-templates\/(?<id>[^/]+)$/, documentTemplateRoute],
  [/^\/api\/v1\/document-templates\/(?<id>[^/]+)\/versions$/, documentTemplateVersionsRoute],
  [/^\/api\/v1\/sla\/queue$/, slaQueueRoute],
  [/^\/api\/v1\/records\/(?<id>[^/]+)\/sla$/, recordSlaRoute],
  [/^\/api\/v1\/calendars$/, calendarsRoute],
  [/^\/api\/v1\/sla-policies$/, slaPoliciesRoute],
  [/^\/api\/v1\/recurrence-rules$/, recurrenceRulesRoute],
  [/^\/api\/v1\/approval-policies$/, approvalPoliciesRoute],
];

export interface Res { status: number; text: string; json: any; headers: Headers } // eslint-disable-line @typescript-eslint/no-explicit-any

async function toRes(r: Response): Promise<Res> {
  const text = await r.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* Not JSON */ }
  return { status: r.status, text, json, headers: r.headers };
}

export async function rest(key: string | null, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<Res> {
  const url = new URL(path, "http://sechura.test");
  const hit = ROUTES.map(([re, mod]) => [re.exec(url.pathname), mod] as const).find(([m]) => m);
  if (!hit) throw new Error(`no route for ${path}`);
  const [m, mod] = hit;
  const handler = mod[method] as Handler | undefined;
  if (!handler) throw new Error(`no ${method} on ${path}`);
  const headers: Record<string, string> = { ...extraHeaders };
  if (key) headers.authorization = `Bearer ${key}`;
  let payload: string | undefined;
  if (body !== undefined) {
    payload = typeof body === "string" ? body : JSON.stringify(body);
    headers["content-type"] ??= "application/json";
  }
  const req = new Request(url, { method, headers, body: payload });
  const params = Object.fromEntries(Object.entries(m!.groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]));
  return toRes(await handler(req, { params: Promise.resolve(params) }));
}

function toolRequest(key: string | null, method: string, params: Record<string, unknown>, headers: Record<string, string>) {
  const h: Record<string, string> = { "content-type": "application/json", ...headers };
  if (key) h.authorization = `Bearer ${key}`;
  return new Request("http://sechura.test/api/suite/tools", { method: "POST", headers: h, body: JSON.stringify({ method, params }) });
}

/** Exercise the real gateway endpoint, including refusal of personal keys. */
export async function gateway(key: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return toRes(await gatewayPost(toolRequest(key, method, params, headers)));
}

/** Tool contract fixtures use REST keys to build scoped actors for direct handler calls. */
export async function mcp(key: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}): Promise<Res> {
  if (key && looksLikeSuiteToken(key)) return gateway(key, method, params, headers);
  const req = toolRequest(key, method, params, headers);
  const gate = await authenticate(req);
  if (gate instanceof Response) return toRes(gate);
  const body = await readBody(req, gate.headers);
  if (!body.ok) return toRes(body.res);
  const result = await handleMcpMessage(body.value, { actor: gate.actor }, TOOLS, sechuraMcpHooks());
  return toRes(Response.json(result, { status: result.error ? 400 : 200, headers: gate.headers }));
}

/** tools/call → { isError, text, data } (data = structuredContent). */
export async function tool(key: string, name: string, args: Record<string, unknown> = {}) {
  const r = await mcp(key, "tools/call", { name, arguments: args });
  if (r.status !== 200 || !r.json?.result) throw new Error(`tools/call ${name}: ${r.status} ${r.text}`);
  const result = r.json.result as { isError?: boolean; content: Array<{ text: string }>; structuredContent?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  return { isError: result.isError === true, text: result.content[0]!.text, data: result.structuredContent };
}
