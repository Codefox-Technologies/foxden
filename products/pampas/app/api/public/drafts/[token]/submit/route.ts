import { NextResponse } from "next/server";
import type { RespondentSession } from "@/lib/db/schema";
import { submitDraft } from "@/lib/responses/submit";
import { loadDraft, requireDraftSession } from "@/lib/responses/drafts";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError, rateLimitedResponse, clientIp } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import { LIMITS, type Answers } from "@codefoxai/pampas-core";
export const dynamic = "force-dynamic";

const STATUS: Record<string, number> = {
  draft_not_found: 404,
  version_withdrawn: 410,
  form_closed: 409,
  already_submitted: 409,
  answers_too_large: 413,
  captcha_required: 403,
  respondent_session_expired: 401,
};

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("submit", clientIp(req), { max: 30, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  // §9: every submit on an otp recipient's draft demands the live session —
  // it is also what verifiedEmail/verifiedAt are written from at submit.
  let session: RespondentSession | null = null;
  if (d) {
    const g = await requireDraftSession(d.response, req);
    if (!g.ok) return jsonError(g.code, g.code === "respondent_session_expired" ? 401 : 410, {}, h);
    session = g.session;
  }
  const body = await readJson<{ answers: Answers; hp?: string; captchaToken?: string }>(req, LIMITS.answerPayloadBytes);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const r = await submitDraft(token, body.value, { nowDate: new Date().toISOString().slice(0, 10) }, session);
  if (!r.ok) {
    // never echo submitted values; cap fieldId so a hostile answers-key can't inflate the error body
    const issues = r.issues?.map((i) => ({ fieldId: i.fieldId.slice(0, 64), code: i.code }));
    return jsonError(r.code, STATUS[r.code] ?? 400, issues ? { issues } : {}, h);
  }
  return NextResponse.json({ responseId: r.responseId, rightsToken: r.rightsToken, rightsUrl: r.rightsUrl, thankYou: r.thankYou }, { status: r.alreadySubmitted ? 200 : 201, headers: h });
}
