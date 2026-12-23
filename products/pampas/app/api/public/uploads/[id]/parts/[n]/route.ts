import { NextResponse } from "next/server";
import { acceptPart, uploadOrigins, UPLOAD_STATUS } from "@/lib/uploads/sessions";
import { PART_BYTES } from "@/lib/uploads/quotas";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { readCapped } from "@codefox/shared/http/body";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id } = await params;
  const o = checkOrigin(req, await uploadOrigins(id));
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id, n } = await params;
  const o = checkOrigin(req, await uploadOrigins(id));
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("upload_part", clientIp(req), { max: 240, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const mediaType = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/octet-stream") return jsonError("bad_content_type", 400, {}, h);
  // refuse an oversized body before reading it
  const contentLength = Number(req.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > PART_BYTES) return jsonError("upload_part_size", 400, {}, h);
  if (!/^\d{1,4}$/.test(n) || Number(n) > 4999) return jsonError("upload_part_size", 400, {}, h);
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  // A body with no stated length (chunked, or an HTTP/2 hop) is read only up to the part size: reading stops there and
  // nothing past it is buffered.
  const bytes = await readCapped(req, PART_BYTES);
  if (bytes === null) return jsonError("upload_part_size", 400, {}, h);
  const r = await acceptPart(id, token, Number(n), Buffer.from(bytes.buffer), new Date(), await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, UPLOAD_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ received: r.received, nextPart: r.nextPart }, { status: 200, headers: h });
}
