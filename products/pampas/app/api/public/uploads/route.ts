import { NextResponse } from "next/server";
import { createUploadSession, UPLOAD_STATUS } from "@/lib/uploads/sessions";
import { loadDraft } from "@/lib/responses/drafts";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request) {
  // A preflight never carries the x-pampas-upload-token header (browsers strip
  // custom headers from preflights), so the form's allowedOrigins can't be
  // looked up here. Reflect the origin — the actual POST has the token and
  // enforces the allowlist; a preflight response grants nothing by itself.
  const origin = req.headers.get("origin");
  return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
}

export async function POST(req: Request) {
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("upload", clientIp(req), { max: 60, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ fieldId?: unknown; name?: unknown; type?: unknown; size?: unknown }>(req, 10_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const { fieldId, name, type, size } = body.value;
  if (typeof fieldId !== "string" || typeof name !== "string" || typeof type !== "string" || !Number.isInteger(size)) {
    return jsonError("invalid_body", 400, {}, h);
  }
  const r = await createUploadSession({ resumeToken: token, fieldId, name, declaredMime: type, size: size as number }, new Date(), await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, UPLOAD_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ uploadId: r.uploadId, partSize: r.partSize, expiresAt: r.expiresAt }, { status: 201, headers: h });
}
