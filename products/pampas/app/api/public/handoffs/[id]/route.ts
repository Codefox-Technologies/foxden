import { NextResponse } from "next/server";
import { HANDOFF_STATUS, decideHandoff, handoffStatus } from "@/lib/uploads/handoff";
import { loadDraft } from "@/lib/responses/drafts";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function OPTIONS(req: Request) {
  const origin = req.headers.get("origin");
  return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
}

/** The desktop's poll: has the phone delivered anything yet? Once it has, the proposal rides along. */
export async function GET(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const r = await handoffStatus(token, id, await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, HANDOFF_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json(r, { headers: h });
}

/** The human gate: the desktop signer accepts the proposed ink (and then uploads it itself), or discards it. */
export async function POST(req: Request, ctx: Ctx) {
  const { id } = await ctx.params;
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const body = await readJson<{ decision?: unknown }>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (body.value.decision !== "accept" && body.value.decision !== "discard") return jsonError("invalid_body", 400, {}, h);
  const r = await decideHandoff(token, id, body.value.decision, await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, HANDOFF_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ ok: true }, { headers: h });
}
