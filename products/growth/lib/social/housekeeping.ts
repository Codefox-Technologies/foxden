import type { Housekeeping } from "@/lib/ops/housekeeping";
import { and, lt, sql } from "drizzle-orm";
import { postImports, socialRenditions } from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import { clearOldFigures } from "./figures";
import { RENDITION_TTL_MS } from "./pictures";

/** Each object is deleted, then its row. */
async function sweepRenditions(db: Db, now: Date): Promise<number> {
  const { deleteObject } = await import("@/lib/storage");
  const old = await db.delete(socialRenditions).where(and(lt(socialRenditions.createdAt, new Date(now.getTime() - RENDITION_TTL_MS)))).returning({ name: socialRenditions.name });
  for (const r of old) await deleteObject(`social/${r.name}`).catch(() => {});
  return old.length;
}

/** 7 days for one only read, 90 for one made into drafts. */
async function sweepPostImports(db: Db, now: Date): Promise<number> {
  const before = (days: number) => sql`${new Date(now.getTime() - days * 86_400_000).toISOString()}::timestamptz`;
  const gone = await db
    .delete(postImports)
    .where(sql`(${postImports.state} = 'read' AND ${postImports.createdAt} < ${before(7)}) OR (${postImports.state} <> 'read' AND coalesce(${postImports.madeAt}, ${postImports.createdAt}) < ${before(90)})`)
    .returning({ id: postImports.id });
  return gone.length;
}

export const socialHousekeeping: readonly Housekeeping[] = [
  { name: "social figures past their keep", run: clearOldFigures },
  { name: "Instagram's public pictures past 48 hours", run: sweepRenditions },
  { name: "post imports past their keep (7 days read, 90 made)", run: sweepPostImports },
  { name: "PDFs no post names, past a day", run: async (db: Db, now: Date) => (await import("./documents")).sweepDocuments(db, now) },
  { name: "review links past their keep (90 days after they end)", run: async (db: Db, now: Date) => (await import("./share-links")).sweepShareLinks(db, now) },
  { name: "video uploads not finished within their day", run: async (db: Db, now: Date) => (await import("./videos")).sweepVideoUploads(db, now) },
];
