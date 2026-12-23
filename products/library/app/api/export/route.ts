import { Readable } from "node:stream";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { startExport } from "@/lib/export/export";
import { unauthorized } from "@/lib/files/http";

/**
 * GET /api/export[?space=<spaceId>]: a space for its managers or an admin, the whole organisation for an
 * admin. A space the person cannot read is a 404 like a missing one.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const spaceId = new URL(request.url).searchParams.get("space");
  const started = await startExport({ viewer: viewerOf(user), scope: spaceId ? { kind: "space", spaceId } : { kind: "organisation" } });
  if (!started.ok) return Response.json({ error: started.reason, message: started.message }, { status: { "not-found": 404, forbidden: 403, busy: 429 }[started.reason] });
  return new Response(Readable.toWeb(started.stream) as ReadableStream<Uint8Array>, {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="${started.fileName}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
