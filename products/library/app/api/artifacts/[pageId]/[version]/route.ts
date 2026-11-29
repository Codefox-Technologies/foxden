import { heldFromAgents, readableArtifactFolder, serveFolder } from "@/lib/artifacts/download";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { blobStore } from "@/lib/files/store";

/**
 * GET /api/artifacts/<pageId>/<version>: one version of an interactive page handed back whole, as a zip of its
 * folder (`index.html` and every file it holds), to anyone who reads the page. Always a download. Missing,
 * unreadable and trashed are one 404 (§7.5), as for a file (app/api/files/[pageId]/[version]).
 */
export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ pageId: string; version: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const { pageId, version } = await params;
  if (!/^\d{1,9}$/.test(version)) return notFound();
  const folder = await readableArtifactFolder(getDb(), viewerOf(user), pageId, Number(version));
  // §16.4: an agent is never handed a version that may hold a credential.
  if (!folder || (user.kind === "agent" && heldFromAgents(folder))) return notFound();
  return serveFolder(blobStore(), folder);
}
