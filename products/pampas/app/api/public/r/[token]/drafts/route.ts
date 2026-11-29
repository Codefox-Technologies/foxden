import { NextResponse } from "next/server";
import { db } from "@/lib/db/client";
import { createRecipientDraft, loadRecipientByToken } from "@/lib/responses/drafts";
import { attachSessionResponse, sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

// POST /api/public/r/{token}/drafts — create-or-return the recipient's
// draft, pinned to the current published version. Prefill is delivered
// here and ONLY here (§6). The recipient link bypasses the form password
// gate (ruling 16); otp recipients must present a live session — one
// code for absent/invalid/expired (§9's single renderer path).
const STATUS = {
  recipient_not_found: 404,
  recipient_expired: 410,
  link_used: 410,
  form_not_found: 404,
  form_closed: 409,
  version_withdrawn: 410,
} as const;

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const rf = await loadRecipientByToken(token);
  const o = checkOrigin(req, rf?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const rf = await loadRecipientByToken(token);
  const o = checkOrigin(req, rf?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("draft", clientIp(req), { max: 60, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ hidden?: Record<string, string>; utm?: Record<string, string> }>(req, 10_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (!rf) return jsonError("recipient_not_found", 404, {}, h);
  const now = new Date();
  const { recipient } = rf;
  if (recipient.deletedAt !== null) return jsonError("recipient_withdrawn", 410, {}, h);
  if (recipient.status === "expired" || (recipient.expiresAt !== null && recipient.expiresAt <= now)) return jsonError("recipient_expired", 410, {}, h);

  let sessionId: string | null = null;
  if (recipient.authMode === "otp") {
    const session = await sessionForRequest(req, now);
    if (!session || session.recipientId !== recipient.id) return jsonError("respondent_session_expired", 401, {}, h);
    sessionId = session.id;
  }

  const r = await createRecipientDraft(recipient, rf.form, { hidden: body.value.hidden ?? {}, utm: body.value.utm ?? {} }, now);
  if ("error" in r) return jsonError(r.error, STATUS[r.error], {}, h);
  if (sessionId !== null) await attachSessionResponse(db, sessionId, r.responseId);
  const { existing, recipientStatus: _recipientStatus, ...payload } = r;
  return NextResponse.json(payload, { status: existing ? 200 : 201, headers: h });
}
