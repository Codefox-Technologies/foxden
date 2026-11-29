import { NextResponse } from "next/server";
import { resolveOtpTarget, verifyOtp } from "@/lib/recipients/otp";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// POST /api/public/otp/verify — trade a correct code for a respondent
// session token (24-h sliding, revocable).
//
// Renderer contract (§9): the paired /otp/request fires only on an explicit
// user gesture, never on page load — the server cannot see gestures, so the
// renderer carries that rule.
//
// No-oracle: unknown/invalid tokens answer a uniform 404
// recipient_not_found, and error bodies never echo an email.
const STATUS = {
  invalid_body: 400,
  recipient_not_found: 404,
  recipient_expired: 410,
  recipient_withdrawn: 410,
  otp_locked: 429,
  otp_expired: 410,
  otp_incorrect: 403,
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
  const body = await readJson<{ recipientToken?: unknown; rightsToken?: unknown; code?: unknown }>(req, 1_000);
  const target = body.ok ? await resolveOtpTarget(body.value) : null;
  const o = checkOrigin(req, target?.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("otp", clientIp(req), { max: 10, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (!target!.ok) return jsonError(target!.code, STATUS[target!.code], {}, h);
  if (typeof body.value.code !== "string") return jsonError("invalid_body", 400, {}, h);

  const r = await verifyOtp(target!.recipient.id, body.value.code);
  if (!r.ok) {
    if (r.code === "otp_locked") {
      return jsonError(r.code, STATUS[r.code], {}, { ...h, "retry-after": String(r.retryAfterSeconds) });
    }
    const extra = r.code === "otp_incorrect" ? { attemptsRemaining: r.attemptsRemaining } : {};
    return jsonError(r.code, STATUS[r.code], extra, h);
  }
  return NextResponse.json({ session: r.session, expiresAt: r.expiresAt.toISOString() }, { headers: h });
}
