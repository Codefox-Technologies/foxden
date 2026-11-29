import { Readable } from "node:stream";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { startVault } from "@/lib/export/vault";
import { unauthorized } from "@/lib/files/http";

/**
 * GET /api/export/vault?space=<spaceId>: that space as an Obsidian vault, a zip of the latest version of
 * each page the person can open (lib/export/vault.ts). Anyone who may read the space may take it; a space
 * they cannot read is a 404 like a missing one (§7.5).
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
