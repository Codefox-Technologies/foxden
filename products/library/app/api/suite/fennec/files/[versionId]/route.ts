import { verifyFileRequest, type FileFetchCode } from "@codefox/shared/contracts/files.ts";
import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { fennecPeer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { organisations, roomItems, rooms } from "@/lib/db/schema";
import { blobStore } from "@/lib/files/store";
import { serveBlob } from "@/lib/files/serve";
import { cutDelivery } from "@/lib/rooms/deliver";
import { sourceSpaceIds } from "@/lib/rooms/rooms";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * For Fennec alone: `verifyFileRequest` with the pair's secret, over the path too, so a captured request
 * is no good for another. The signed organisation must be one this Library has. The version must be the
 * open cut of a live item in a room linked to a deal and not deleted, and the delivery boundary must still
 * serve it.
 */
/** A room that is out (`roomIsOut`): one held, or a draft nobody has published, has sent nothing, so its files are not there. */
const OUT = and(isNull(rooms.held), or(isNotNull(rooms.publishedAt), isNull(rooms.opensOnPublish)));

const refuse = (code: FileFetchCode, status: number) => Response.json({ error: code }, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request, ctx: { params: Promise<{ versionId: string }> }) {
  const peer = fennecPeer();
  if (!peer) return refuse("not_configured", 503);
  const url = new URL(request.url);
  const verified = verifyFileRequest({ pathWithQuery: url.pathname + url.search, headers: request.headers, secretFor: (app) => (app === "fennec" ? peer.secret : null), allowedApps: ["fennec"] });
  if (!verified.ok) return refuse(verified.code, verified.status);
  const db = getDb();
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(eq(organisations.id, verified.orgId));
  if (!org) return refuse("org_mismatch", 403);
  const { versionId } = await ctx.params;
  const [row] = await db
    .select({ room: rooms, pageId: roomItems.pageId })
    .from(roomItems)
    .innerJoin(rooms, and(eq(rooms.organisationId, roomItems.organisationId), eq(rooms.id, roomItems.roomId)))
    .where(and(eq(roomItems.organisationId, org.id), eq(roomItems.versionId, versionId), isNull(roomItems.removedAt), isNull(roomItems.withdrawnAt), isNotNull(rooms.fennecDealId), isNull(rooms.deletedAt), OUT))
    .limit(1);
  if (!row) return refuse("not_found", 404);
  const cut = await cutDelivery(db, row.room, await sourceSpaceIds(db, row.room), row.pageId, versionId);
  if (!cut.ok || !cut.version.blob) return refuse(cut.ok ? "not_found" : "not_exportable", cut.ok ? 404 : 403);
  console.info(`[fennec] served ${versionId}` + (verified.requestedBy ? ` for ${verified.requestedBy}` : ""));
  return serveBlob(blobStore(), { ...cut.version.blob, fileName: cut.version.fileName ?? cut.page.title }, request, { download: true });
}
