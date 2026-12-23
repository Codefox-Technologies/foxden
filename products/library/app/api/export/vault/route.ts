import { Readable } from "node:stream";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { startVault } from "@/lib/export/vault";
import { unauthorized } from "@/lib/files/http";

/**
 * GET /api/export/vault?space=<spaceId>: anyone who may read the space may take the pages they can open. A
 * space they cannot read is a 404 like a missing one.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const spaceId = new URL(request.url).searchParams.get("space") ?? "";
  const started = await startVault(getDb(), viewerOf(user), spaceId);
  if (!started.ok) return Response.json({ error: started.reason, message: started.message }, { status: started.reason === "busy" ? 429 : 404 });
  return new Response(Readable.toWeb(started.stream) as ReadableStream<Uint8Array>, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${started.fileName}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
