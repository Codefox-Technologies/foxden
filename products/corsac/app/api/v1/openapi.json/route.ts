import { requireApiKey } from "@/lib/api/auth";
import { buildOpenApiDocument } from "@/lib/api/openapi";
import { env } from "@/lib/config/env";

/**
 * GET /api/v1/openapi.json — the generated OpenAPI 3.1 document. Authed like
 * every /api/v1 sibling: the doc is discovery metadata FOR key holders, not
 * a public surface.
 */
export async function GET(req: Request): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  return Response.json(buildOpenApiDocument(env().BASE_URL), {
    headers: { "cache-control": "no-store" },
  });
}
