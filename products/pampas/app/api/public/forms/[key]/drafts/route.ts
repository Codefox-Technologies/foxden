import { NextResponse } from "next/server";
import { createDraft } from "@/lib/responses/drafts";
import { loadPublished } from "@/lib/forms/service";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { jsonError, rateLimitedResponse, clientIp } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
import { verifyPreviewToken } from "@/lib/responses/preview";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const pub = await loadPublished(key);
  const o = checkOrigin(req, pub?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("draft", clientIp(req), { max: 60, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ hidden?: Record<string, string>; utm?: Record<string, string>; preview?: unknown; pw?: unknown; version?: unknown }>(req, 10_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  const forceTestMode = typeof body.value.preview === "string"
    && pub !== null
    && verifyPreviewToken(body.value.preview, pub.form.id, pub.version.id);
  const r = await createDraft({
    formKey: key,
    hidden: body.value.hidden ?? {},
    utm: body.value.utm ?? {},
    forceTestMode,
    pw: typeof body.value.pw === "string" ? body.value.pw : undefined,
    version: typeof body.value.version === "number" ? body.value.version : undefined,
  });
  if ("error" in r) return jsonError(r.error, r.error === "form_not_found" ? 404 : r.error === "version_withdrawn" || r.error === "version_changed" ? 410 : r.error === "password_required" ? 401 : 409, {}, h);
  return NextResponse.json(r, { status: 201, headers: h });
}
