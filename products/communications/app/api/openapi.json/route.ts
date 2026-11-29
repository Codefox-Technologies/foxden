import { config } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { buildOpenApiDocument } from "@/lib/api/openapi";
import { requireStaff } from "@/lib/http/auth";
import { routeResponse } from "@/lib/http/response";

export const dynamic = "force-dynamic";

/**
 * GET /api/openapi.json — the generated OpenAPI 3.1 description of this
 * install's API (`lib/api/openapi.ts`).
 *
 * Authed like every other staff route: this is discovery metadata for someone
 * who already holds a session, not a public surface. It answers as itself
 * rather than inside the `{ data }` envelope, because a caller feeds it to a
 * client generator that expects an OpenAPI document and nothing else.
 */
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    await requireStaff(request, getDatabase());
    return Response.json(buildOpenApiDocument(config().BASE_URL), {
      headers: { "cache-control": "no-store" },
    });
  });
}
