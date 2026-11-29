import { NextResponse } from "next/server";
import { loadDraft, requireDraftSession, sendResumeLink } from "@/lib/responses/drafts";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// POST /api/public/drafts/{token}/resume-link — email the draft's resume
// link to the address the respondent typed. The email is the §8 FIXED
// template (form title + link) — draft content can never reach it.
const STATUS = {
  draft_not_found: 404,
  already_submitted: 409,
  email_invalid: 422,
  email_disposable: 422,
  resume_limit: 429,
  email_limited: 429,
} as const;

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
  const rl = rateLimitInfo("resume_link", clientIp(req), { max: 5, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  // §9: an otp recipient's draft demands the live session here too — the
  // resume email is a fill surface like GET/PUT/submit. Anonymous and
  // link-recipient drafts pass with none.
  if (d) {
    const g = await requireDraftSession(d.response, req);
    if (!g.ok) return jsonError(g.code, g.code === "respondent_session_expired" ? 401 : 410, {}, h);
  }
  const body = await readJson<{ email?: unknown }>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const email = typeof body.value.email === "string" ? body.value.email : "";
  const r = await sendResumeLink(token, email, clientIp(req));
  // No mail service is set up: no email went out, so the answer says so and carries the link for the
  // respondent to keep (an error status, so an older renderer never shows "check your inbox").
  if (!r.ok) {
    if ("resumeUrl" in r) return jsonError(r.code, 409, { resumeUrl: r.resumeUrl }, h);
    return jsonError(r.code, STATUS[r.code], {}, h);
  }
  return NextResponse.json({ sent: true }, { headers: h });
}
