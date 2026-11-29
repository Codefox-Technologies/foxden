import { NextResponse } from "next/server";
import { completeUpload, uploadOrigins, UPLOAD_STATUS } from "@/lib/uploads/sessions";
import { sessionForRequest } from "@/lib/recipients/session";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

export async function OPTIONS(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const o = checkOrigin(req, await uploadOrigins(id));
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const o = checkOrigin(req, await uploadOrigins(id));
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("upload", clientIp(req), { max: 60, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const token = req.headers.get("x-pampas-upload-token") ?? "";
  const r = await completeUpload(id, token, await sessionForRequest(req));
  if (!r.ok) return jsonError(r.code, UPLOAD_STATUS[r.code] ?? 400, {}, h);
  return NextResponse.json({ fileId: r.fileId, name: r.name, size: r.size }, { status: 200, headers: h });
}
