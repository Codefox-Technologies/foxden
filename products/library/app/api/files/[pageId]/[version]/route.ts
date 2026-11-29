import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { readableFileVersion } from "@/lib/files/read";
import { serveBlob } from "@/lib/files/serve";
import { blobStore } from "@/lib/files/store";

/**
 * GET /api/files/<pageId>/<version>: one version's bytes, streamed with byte ranges (the preview's PDF.js
 * and video), `?download=1` as an attachment. Missing, unreadable, trashed and purged are one 404 (§7.5).
 */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ pageId: string; version: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const { pageId, version } = await params;
  if (!/^\d{1,9}$/.test(version)) return notFound();
  const blob = await readableFileVersion(getDb(), viewerOf(user), pageId, Number(version));
  if (!blob) return notFound();
  return serveBlob(blobStore(), blob, request, { download: new URL(request.url).searchParams.has("download") });
}
