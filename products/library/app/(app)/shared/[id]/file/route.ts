import { routeUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { notFound, unauthorized } from "@/lib/files/http";
import { serveBlob } from "@/lib/files/serve";
import { blobStore } from "@/lib/files/store";
import { deliverable } from "@/lib/outsiders/deliver";
import { memberShare } from "@/lib/shares/read";
import { pinOf } from "@/lib/shares/share";

/** GET /shared/<id>/file[?download=1]: the file version shared with this colleague. */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await routeUser();
  if (!user) return unauthorized();
  const share = await memberShare(getDb(), viewerOf(user), (await params).id);
  if (!share) return notFound();
  const delivery = await deliverable(getDb(), { organisationId: share.organisationId, pageId: share.pageId }, pinOf(share));
  if (!delivery.ok || delivery.page.kind !== "file" || !delivery.version.blob) return notFound();
  const download = new URL(request.url).searchParams.get("download") === "1";
  return serveBlob(blobStore(), { ...delivery.version.blob, fileName: delivery.version.fileName ?? delivery.page.title }, request, { download });
}
