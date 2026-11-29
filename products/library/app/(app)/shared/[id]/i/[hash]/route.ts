import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { serveBlob } from "@/lib/files/serve";
import { blobStore, HASH } from "@/lib/files/store";
import { deliverable, deliveredBlob } from "@/lib/outsiders/deliver";
import { memberShare } from "@/lib/shares/read";
import { pinOf } from "@/lib/shares/share";

/** GET /shared/<id>/i/<sha256>: an image the doc version shared with this colleague shows; 404 for any other. */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; hash: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const { id, hash } = await params;
  if (!HASH.test(hash)) return notFound();
  const share = await memberShare(getDb(), viewerOf(user), id);
  if (!share) return notFound();
  const delivery = await deliverable(getDb(), { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  if (!delivery.ok || delivery.page.kind !== "doc") return notFound();
  const blob = await deliveredBlob(getDb(), delivery, hash);
  return blob ? serveBlob(blobStore(), { ...blob, fileName: hash }, request) : notFound();
}
