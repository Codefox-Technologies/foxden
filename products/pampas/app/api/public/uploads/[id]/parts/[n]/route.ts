import { NextResponse } from "next/server";
import { acceptPart, uploadOrigins, UPLOAD_STATUS } from "@/lib/uploads/sessions";
import { PART_BYTES } from "@/lib/uploads/quotas";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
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
  // A body with no stated length (chunked, or an HTTP/2 hop) is read only up to the part size.
  const bytes = await readCapped(req, PART_BYTES);
  if (bytes === null) return jsonError("upload_part_size", 400, {}, h);
  const r = await acceptPart(id, token, Number(n), bytes, new Date(), await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, UPLOAD_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ received: r.received, nextPart: r.nextPart }, { status: 200, headers: h });
}

/** The body, or null once it passes `cap` bytes (reading stops there; nothing past it is buffered). */
async function readCapped(req: Request, cap: number): Promise<Buffer | null> {
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}
