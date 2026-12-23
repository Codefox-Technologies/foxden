import { heldFromAgents, readableArtifactFolder, serveFolder } from "@/lib/artifacts/download";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { blobStore } from "@/lib/files/store";

/**
 * GET /api/artifacts/<pageId>/<version>: the version's folder as a zip, always a download. Missing,
 * unreadable and trashed are one 404.
 */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ pageId: string; version: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const { pageId, version } = await params;
  if (!/^\d{1,9}$/.test(version)) return notFound();
  const folder = await readableArtifactFolder(getDb(), viewerOf(user), pageId, Number(version));
  // An agent is never handed a version that may hold a credential.
  if (!folder || (user.kind === "agent" && heldFromAgents(folder))) return notFound();
  return serveFolder(blobStore(), folder);
}
