import { NextResponse } from "next/server";
import { requestOtp, resolveOtpTarget } from "@/lib/recipients/otp";
import { maskEmail } from "@/lib/recipients/tokens";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// POST /api/public/otp/request — issue (or reuse) a code for an OTP
// recipient, addressed ONLY to the stored email (§9).
//
// Renderer contract (§9): a code is requested only on an explicit user
// gesture, never on page load — the server cannot see gestures, so the
// renderer carries that rule.
//
// No-oracle: unknown/invalid tokens and link recipients answer a uniform
// 404 recipient_not_found; error bodies never echo an email — the masked
// email rides only in the success payload.
const STATUS = {
  invalid_body: 400,
  recipient_not_found: 404,
  recipient_expired: 410,
  recipient_withdrawn: 410,
  otp_locked: 429,
  otp_limit: 429,
  email_limited: 429,
  mail_off: 409,
} as const;

export async function OPTIONS(req: Request) {
  // A preflight carries no body, so the token — and with it the form's
  // allowedOrigins — can't be resolved here. Reflect the origin: the actual
  // POST resolves the form and enforces the allowlist; a preflight response
  // grants nothing by itself.
  const origin = req.headers.get("origin");
  return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
}

export async function POST(req: Request) {
  const body = await readJson<{ recipientToken?: unknown; rightsToken?: unknown }>(req, 1_000);
  const target = body.ok ? await resolveOtpTarget(body.value) : null;
  const o = checkOrigin(req, target?.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("otp", clientIp(req), { max: 10, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (!target!.ok) return jsonError(target!.code, STATUS[target!.code], {}, h);

  const r = await requestOtp(target!.recipient.id);
  if (!r.ok) {
    const headers = r.code === "otp_locked" ? { ...h, "retry-after": String(r.retryAfterSeconds) } : h;
    return jsonError(r.code, STATUS[r.code], {}, headers);
  }
  return NextResponse.json(
    { maskedEmail: maskEmail(target!.recipient.email), expiresAt: r.expiresAt.toISOString(), reissued: r.reissued },
    { headers: h },
  );
}
