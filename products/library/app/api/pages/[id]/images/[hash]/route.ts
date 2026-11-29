import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { readablePageImage } from "@/lib/files/read";
import { serveBlob } from "@/lib/files/serve";
import { blobStore, HASH } from "@/lib/files/store";

/** GET /api/pages/<pageId>/images/<hash>: an image a doc refers to, for the doc's readers only; 404 otherwise. */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; hash: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const { id, hash } = await params;
  if (!HASH.test(hash)) return notFound();
  const blob = await readablePageImage(getDb(), viewerOf(user), id, hash);
  if (!blob) return notFound();
  return serveBlob(blobStore(), blob, request);
}
