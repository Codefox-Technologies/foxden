import { NextResponse } from "next/server";
import { latestRecipientResponse, loadRecipientByToken } from "@/lib/responses/drafts";
import { loadPublished } from "@/lib/forms/service";
import { publicFormPayload } from "@/lib/forms/public-payload";
import { maskEmail } from "@/lib/recipients/tokens";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// GET /api/public/r/{token} — resolve a recipient link. Records NOTHING
// (§6: no status flip, no audit — only the drafts POST flips to opened).
// No-oracle: unknown tokens answer a uniform 404; an otp recipient
// without a live session gets EXACTLY { authMode, maskedEmail } — no
// definition, no status, and never any prefill on a GET.

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const rf = await loadRecipientByToken(token);
  const o = checkOrigin(req, rf?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const rf = await loadRecipientByToken(token);
  const o = checkOrigin(req, rf?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = { ...corsHeaders(o.origin), "cache-control": "private, max-age=0" };
  const rl = rateLimitInfo("recipient", clientIp(req), { max: 60, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  if (!rf) return jsonError("recipient_not_found", 404, {}, h);
  const now = new Date();
  const { recipient, form } = rf;
  if (recipient.deletedAt !== null) return jsonError("recipient_withdrawn", 410, {}, h);
  if (recipient.status === "expired" || (recipient.expiresAt !== null && recipient.expiresAt <= now)) return jsonError("recipient_expired", 410, {}, h);
  if (recipient.singleUse) {
    const prior = await latestRecipientResponse(recipient.id);
    if (prior && (prior.status === "submitted" || prior.status === "edited")) return jsonError("link_used", 410, {}, h);
  }

  let verified: Record<string, string> = {};
  if (recipient.authMode === "otp") {
    if (recipient.email === null) return jsonError("recipient_not_found", 404, {}, h); // hard-deleted address: no surface left
    const session = await sessionForRequest(req, now);
    if (!session || session.recipientId !== recipient.id) {
      return NextResponse.json({ authMode: "otp", maskedEmail: maskEmail(recipient.email) }, { headers: h });
    }
    verified = { verifiedEmail: maskEmail(session.verifiedEmail) };
  }

  const pub = await loadPublished(form.key);
  if (!pub) return jsonError("form_not_found", 404, {}, h);
  return NextResponse.json({ authMode: recipient.authMode, status: recipient.status, form: await publicFormPayload(pub), ...verified }, { headers: h });
}
