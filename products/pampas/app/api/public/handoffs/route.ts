import { NextResponse } from "next/server";
import { qrSvg } from "@codefox/shared/qr/encode.ts";
import { HANDOFF_STATUS, mintHandoff } from "@/lib/uploads/handoff";
import { loadDraft } from "@/lib/responses/drafts";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readJson } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request) {
  const origin = req.headers.get("origin");
  return new Response(null, { status: 204, headers: origin ? corsHeaders(origin) : {} });
}

/** The desktop mints a phone handoff for one of its draft's signature fields. Auth, CORS and limits exactly as /uploads. */
export async function POST(req: Request) {
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  const d = await loadDraft(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("handoff-mint", clientIp(req), { max: 20, windowMs: 10 * 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const body = await readJson<{ fieldId?: unknown }>(req, 1_000);
  if (!body.ok) return jsonError(body.error, 400, {}, h);
  if (typeof body.value.fieldId !== "string") return jsonError("invalid_body", 400, {}, h);
  const r = await mintHandoff({ resumeToken: token, fieldId: body.value.fieldId }, await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, HANDOFF_STATUS[r.code] ?? 400, {}, h);
  // The symbol is rendered here: the widget may carry no QR library, and the
  // URL it encodes is this server's to know.
  return NextResponse.json({ id: r.id, url: r.url, expiresAt: r.expiresAt, qrSvg: qrSvg(r.url) }, { status: 201, headers: h });
}
