import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { problem } from "@codefox/shared/http/problems";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { getRecipient } from "@/lib/documents/recipients";
import { isParticipantRole } from "@/lib/documents/roles";
import { embedAllowedOrigins } from "@/lib/embed/allowlist";
import { isAllowedOrigin, normalizeOrigin } from "@/lib/embed/origins";

/**
 * GET /api/v1/recipients/{id}/signing-url — the ONE sanctioned egress for a
 * signing token (spec §8/§12.7): senders who distribute links out-of-band
 * fetch them here, never from any other response body. CCs have no ceremony
 * (404); links are live only while the document is pending (409 otherwise).
 *
 * `?embed=true&return_origin=<origin>` asks for a link to frame in the
 * caller's own app. The origin must be on the embedding
 * allowlist or no link is issued: the page would refuse to be framed there
 * anyway, and failing here tells the integrator why.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const rcp = await getRecipient(db, id);
  if (!rcp) return problem(404, "Not found", `recipient not found: ${id}`);
  const doc = await requireKeyDocument(key, rcp.documentId);
  if (doc instanceof Response) return doc;
  if (!isParticipantRole(rcp.role) || !rcp.signingToken)
    return problem(404, "Not found", "CC recipients have no signing ceremony");
  if (doc.status !== "pending")
    return problem(
      409,
      "Conflict",
      `Document is ${doc.status}: signing links are live only while the document is pending`,
    );
  const url = `${env().BASE_URL}/sign/${rcp.signingToken}`;
  const query = new URL(req.url).searchParams;
  const embed = query.get("embed");
  if (embed === null || embed === "false") return Response.json({ url });
  if (embed !== "true") return problem(422, "Unprocessable", "embed must be true or false");
  const origin = normalizeOrigin(query.get("return_origin") ?? "");
  if (!origin)
    return problem(
      422,
      "Unprocessable",
      "return_origin is required with embed=true and must be a bare origin such as https://app.example.com",
    );
  if (!isAllowedOrigin(origin, await embedAllowedOrigins()))
    return problem(
      403,
      "Forbidden",
      `${origin} is not an allowed embedding origin: add it in Settings or EMBED_ALLOWED_ORIGINS`,
    );
  return Response.json({ url: `${url}?embed=1&return_origin=${encodeURIComponent(origin)}` });
}
