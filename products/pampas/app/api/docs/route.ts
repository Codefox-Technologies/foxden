import { requireApiKey } from "@/lib/api/auth";
import { renderApiDocsHtml } from "@/lib/api/docs-html";
import { buildOpenApiDocument } from "@/lib/api/openapi";
import { currentUser } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";

/**
 * GET /api/docs: the one-page HTML API reference (§11): the endpoint table
 * generated from the OpenAPI document. Operators arrive with a session cookie, integrators with
 * a bearer key — either passes; neither is the bearer 401 problem. Every URL
 * comes from env().BASE_URL, never the request Host (§4).
 */
export async function GET(req: Request): Promise<Response> {
  const user = await currentUser();
  if (user === null) {
    const key = await requireApiKey(req, "read");
    if (key instanceof Response) return key;
  }
  const html = renderApiDocsHtml(buildOpenApiDocument(env().BASE_URL));
  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
