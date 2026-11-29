import { NextResponse } from "next/server";
import { LIMITS, type Answers } from "@codefoxai/pampas-core";
import { loadByRightsToken, rightsDelete, rightsEdit, rightsView } from "@/lib/responses/rights";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// Uniform, answer-free bodies (§10 no-oracle): unknown token → 404
// rights_not_found; tombstoned → 410 response_deleted; step-up wanted → 401
// otp_required (the rights page then drives /otp/request with the
// rightsToken). Never an echo of answers or names.
const STATUS: Record<string, number> = {
  rights_not_found: 404,
  response_deleted: 410,
  otp_required: 401,
  editing_disabled: 409,
  answers_too_large: 413,
};

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("rights", clientIp(req), { max: 30, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const r = await rightsView(token, req);
  if (!r.ok) return jsonError(r.code, STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json(r.view, { headers: h });
}

// §6: an edit re-runs submit's gates — same rate bucket, same payload cap,
// same validation codes (422 + issues). Success returns the ROTATED token.
export async function PUT(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("submit", clientIp(req), { max: 30, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ answers: Answers }>(req, LIMITS.answerPayloadBytes);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const r = await rightsEdit(token, req, { answers: body.value.answers });
  if (!r.ok) {
    // never echo submitted values; cap fieldId so a hostile answers-key can't inflate the error body
    const issues = r.issues?.map((i) => ({ fieldId: i.fieldId.slice(0, 64), code: i.code }));
    return jsonError(r.code, STATUS[r.code] ?? (issues ? 422 : 400), issues ? { issues } : {}, h);
  }
  return NextResponse.json({ rightsToken: r.rightsToken, rightsUrl: r.rightsUrl, editedAt: r.editedAt }, { headers: h });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("rights", clientIp(req), { max: 30, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const r = await rightsDelete(token, req);
  if (!r.ok) return jsonError(r.code, STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ deleted: true }, { headers: h }); // idempotent — alreadyDeleted answers the same
}
