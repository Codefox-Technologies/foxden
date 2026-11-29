import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { spaceLogo } from "@/lib/spaces/logo";

/**
 * GET /s/<slug>/logo: the logo a space's row draws (its manager's upload, else its linked record's), for anyone who
 * can read the space. The headers are the room logo's; a request naming the logo's SHA-256 (`?v=<sha>`, as a row
 * links it) is cached for good, since that URL can only ever be those bytes.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return new Response("Sign in again.", { status: 401 });
  const logo = await spaceLogo(getDb(), viewerOf(user), (await params).slug);
  if (!logo) return new Response("Not found", { status: 404 });
  const named = new URL(request.url).searchParams.get("v") === logo.sha256;
  return new Response(new Uint8Array(logo.bytes), {
    headers: {
      "content-type": logo.type,
      "cache-control": named ? "private, max-age=31536000, immutable" : "private, no-cache",
      etag: `"${logo.sha256}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
    },
  });
}
