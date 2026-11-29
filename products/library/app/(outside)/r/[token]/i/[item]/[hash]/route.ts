import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { blobs } from "@/lib/db/schema";
import { serveBlob } from "@/lib/files/serve";
import { blobStore, HASH } from "@/lib/files/store";
import { VISIT_COOKIE } from "@/lib/outsiders/session";
import { itemById, itemView } from "@/lib/rooms/deliver";
import { roomNotFound } from "@/lib/rooms/http";
import { openVisit } from "@/lib/rooms/visitor";

/** GET /r/<t>/i/<item>/<hash>: one image a doc item's served version shows; any other is a 404 (lib/outsiders/deliver.ts). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ token: string; item: string; hash: string }> }): Promise<Response> {
  const { token, item: itemId, hash } = await params;
  if (!HASH.test(hash)) return roomNotFound();
  const db = getDb();
  const v = await openVisit(db, token, (await cookies()).get(VISIT_COOKIE)?.value);
  if (!v) return roomNotFound();
  const item = await itemById(db, v.room, itemId);
  if (!item) return roomNotFound();
  const view = await itemView(db, v.room, v.reader, item);
  if (view.state !== "open" || view.page.kind !== "doc" || !view.version.hashes.has(hash)) return roomNotFound();
  const [b] = await db.select({ hash: blobs.hash, size: blobs.size, contentType: blobs.contentType }).from(blobs).where(eq(blobs.hash, hash));
  if (!b) return roomNotFound();
  return serveBlob(blobStore(), { ...b, fileName: "image" }, request);
}
