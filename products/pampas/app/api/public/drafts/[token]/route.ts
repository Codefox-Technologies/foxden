import { NextResponse } from "next/server";
import { loadDraft, readDraft, requireDraftSession, saveDraft } from "@/lib/responses/drafts";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError, clientIp } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { publicFormDisclosure } from "@/lib/forms/public-payload";
import { LIMITS } from "@codefoxai/pampas-core";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

// GET — read a draft for resuming (ruling 13). A draft owned by an otp
// recipient demands a matching session: one code (401
// respondent_session_expired) for absent/invalid/expired alike.
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  if (!rateLimit("draft", clientIp(req), { max: 60, windowMs: 60_000 })) return jsonError("rate_limited", 429, {}, h);
  if (d) {
    const g = await requireDraftSession(d.response, req);
    if (!g.ok) return jsonError(g.code, g.code === "respondent_session_expired" ? 401 : 410, {}, h);
  }
  const r = await readDraft(token);
  if (!r) return jsonError("draft_not_found", 404, {}, h);
  if (r.status === "draft") {
    if (!d) return jsonError("draft_not_found", 404, {}, h);
    // testMode: the resume page shows the same test-mode notice as /f.
    return NextResponse.json({ ...r, disclosure: await publicFormDisclosure(d), testMode: d.response.testMode }, { headers: h });
  }
  return NextResponse.json(r, { headers: h });
}

export async function PUT(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  if (!rateLimit("draft", clientIp(req), { max: 60, windowMs: 60_000 })) return jsonError("rate_limited", 429, {}, h);
  // §9: every save on an otp recipient's draft demands the live session
  if (d) {
    const g = await requireDraftSession(d.response, req);
    if (!g.ok) return jsonError(g.code, g.code === "respondent_session_expired" ? 401 : 410, {}, h);
  }
  const body = await readJson<{ answers: Record<string, unknown>; currentPageId: string; updatedAt: string }>(req, LIMITS.answerPayloadBytes);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const r = await saveDraft(token, body.value);
  if ("error" in r) {
    const status = r.error === "draft_not_found" ? 404 : r.error === "already_submitted" ? 409 : 400;
    return jsonError(r.error, status, {}, h);
  }
  return NextResponse.json(r, { headers: h });
}
