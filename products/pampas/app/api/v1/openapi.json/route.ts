import { apiGate } from "@/lib/api/gate";
import { buildOpenApiDocument } from "@/lib/api/openapi";
import { env } from "@/lib/config/env";

/**
 * GET /api/v1/openapi.json — the generated OpenAPI 3.1 document. Gated like
 * every /api/v1 sibling (the doc is discovery metadata FOR key holders, not a
 * public surface). Every URL in the document comes from env().BASE_URL —
 * never the request Host (§4).
 */
export async function GET(req: Request): Promise<Response> {
  const gate = await apiGate(req, "read");
  if (gate instanceof Response) return gate;
  return Response.json(buildOpenApiDocument(env().BASE_URL), {
    headers: { ...gate.headers, "cache-control": "no-store" },
  });
}
