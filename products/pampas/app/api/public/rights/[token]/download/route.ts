import { loadByRightsToken, rightsDownload } from "@/lib/responses/rights";
import { contentDispositionFor } from "@/lib/files/signed-url";
import { checkOrigin, corsHeaders } from "@/lib/origins";
import { clientIp, jsonError, rateLimitedResponse } from "@/lib/http";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit";
export const dynamic = "force-dynamic";

const STATUS = { rights_not_found: 404, response_deleted: 410, otp_required: 401 } as const;

export async function OPTIONS(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  return new Response(null, { status: 204, headers: o.ok ? corsHeaders(o.origin) : {} });
}

// POST, not GET (§6): a link scanner prefetching the rights URL learns nothing.
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const d = await loadByRightsToken(token);
  const o = checkOrigin(req, d?.form.allowedOrigins ?? []);
  if (!o.ok) return jsonError(o.code, 403);
  const h = corsHeaders(o.origin);
  const rl = rateLimitInfo("rights_download", clientIp(req), { max: 6, windowMs: 60_000 });
  if (!rl.ok) return rateLimitedResponse(rl, h);
  const r = await rightsDownload(token, req);
  if (!r.ok) return jsonError(r.code, STATUS[r.code], {}, h);
  return new Response(new Uint8Array(r.zip), {
    headers: {
      ...h,
      "content-type": "application/zip",
      "content-disposition": contentDispositionFor(r.filename, false),
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=0",
    },
  });
}
