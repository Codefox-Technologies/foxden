/**
 * Upload quotas per space (`LIBRARY_SPACE_QUOTA_MB`, 0 for none, or `spaces.upload_quota_mb`). An upload
 * past it is refused before anything refers to its bytes.
 * A space's use is the size of every distinct file its pages hold, the trash included, never a purged one.
 * The same bytes in another space count there as well: a discount would tell an uploader that a file they
 * cannot see is in a space they cannot read. Imports and mirrors are not held to it.
 * Uploads to one space are serialised on `QUOTA_LOCK`, taken after the page lock or the space's tree lock
 * and before the row lock `holdBlob` takes: everything must take them in that order.
 */
import { formatBytes } from "@codefox/shared/format";
import { and, eq, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { audit, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { requireSpaceRight, type Viewer } from "@/lib/spaces/access";

/** The advisory lock's first key; the second is `hashtext(space_id)`. */
export const QUOTA_LOCK = 874_233_917;

const MB = 1024 * 1024;

/** The distinct hashes a space's pages hold: their file versions' bytes and the images their docs use. */
const heldBy = (spaceId: string) => sql`
  SELECT r.hash FROM blob_refs r JOIN pages p ON p.id = r.page_id WHERE p.space_id = ${spaceId}
  UNION
  SELECT r.hash FROM blob_refs r JOIN versions v ON v.id = r.version_id JOIN pages p ON p.id = v.page_id WHERE p.space_id = ${spaceId}`;

export async function spaceUsage(db: DbOrTx, spaceId: string): Promise<number> {
  const [row] = (await db.execute(sql`SELECT coalesce(sum(b.size), 0) AS used FROM blobs b WHERE b.hash IN (${heldBy(spaceId)})`)) as unknown as Array<{ used: string | number }>;
  return Number(row?.used ?? 0);
}

/** A space's quota in bytes: its own, else the operator's default; null for none. */
export function quotaBytes(space: { uploadQuotaMb: number | null }, defaultMb = env().LIBRARY_SPACE_QUOTA_MB): number | null {
  const mb = space.uploadQuotaMb ?? defaultMb;
  return mb > 0 ? mb * MB : null;
}

export interface SpaceQuota {
  used: number;
  /** In bytes; null for none. */
  quota: number | null;
  own: boolean;
  /** Its own, in MB, as an admin set it; null for the install's default. */
  ownMb: number | null;
}

export async function spaceQuota(db: DbOrTx, spaceId: string): Promise<SpaceQuota> {
  const [space] = await db.select({ uploadQuotaMb: spaces.uploadQuotaMb }).from(spaces).where(eq(spaces.id, spaceId));
  const ownMb = space?.uploadQuotaMb ?? null;
  return { used: await spaceUsage(db, spaceId), quota: quotaBytes({ uploadQuotaMb: ownMb }), own: ownMb !== null, ownMb };
}

export interface OverQuota {
  ok: false;
  reason: "over-quota";
  message: string;
  used: number;
  quota: number;
}

const overQuota = (used: number, quota: number, size: number | null): OverQuota => ({
  ok: false,
  reason: "over-quota",
  used,
  quota,
  message:
    size === null
      ? `This space has used ${formatBytes(used)} of its ${formatBytes(quota)} upload quota, so nothing more can be uploaded to it. Remove files from it (and empty them from the trash), or ask a manager to raise its quota.`
      : `This space has used ${formatBytes(used)} of its ${formatBytes(quota)} upload quota, and this file (${formatBytes(size)}) would take it past that. Remove files from it (and empty them from the trash), or ask a manager to raise its quota.`,
});

async function quotaOf(db: DbOrTx, spaceId: string): Promise<number | null> {
  const [space] = await db.select({ uploadQuotaMb: spaces.uploadQuotaMb }).from(spaces).where(eq(spaces.id, spaceId));
  return space ? quotaBytes(space) : null;
}

/** Before an upload's bytes are read: a space already at its quota takes nothing more. */
export async function refuseIfFull(db: DbOrTx, spaceId: string): Promise<OverQuota | null> {
  const quota = await quotaOf(db, spaceId);
  if (quota === null) return null;
  const used = await spaceUsage(db, spaceId);
  return used >= quota ? overQuota(used, quota, null) : null;
}

/** In the transaction that will refer to the blob. Takes the space's quota lock until it ends. */
export async function refuseOverQuota(tx: Tx, spaceId: string, blob: { hash: string; size: number }): Promise<OverQuota | null> {
  const quota = await quotaOf(tx, spaceId);
  if (quota === null) return null;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${spaceId}))`);
  const [held] = (await tx.execute(sql`SELECT 1 AS held FROM (${heldBy(spaceId)}) h WHERE h.hash = ${blob.hash} LIMIT 1`)) as unknown as unknown[];
  if (held) return null;
  const used = await spaceUsage(tx, spaceId);
  return used + blob.size > quota ? overQuota(used, quota, blob.size) : null;
}

/** An admin sets a space's own quota in MB (0: none), or `null` to go back to the install's default. Audited. */
export async function setSpaceQuota(db: DbOrTx, viewer: Viewer, spaceId: string, mb: number | null): Promise<void> {
  if (viewer.role !== "admin") throw new Error("Only a manager sets a space's upload quota.");
  if (mb !== null && (!Number.isInteger(mb) || mb < 0 || mb > 100_000_000)) throw new Error("A quota is a whole number of MB, 0 for none, or blank for this instance's default.");
  await db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const space = await requireSpaceRight(tx, viewer, spaceId, "read");
    const [was] = await tx.select({ mb: spaces.uploadQuotaMb }).from(spaces).where(and(eq(spaces.id, spaceId), eq(spaces.organisationId, viewer.organisationId)));
    if ((was?.mb ?? null) === mb) return;
    await tx.update(spaces).set({ uploadQuotaMb: mb }).where(eq(spaces.id, space.id));
    await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "space.upload_quota", subjectKind: "space", subjectId: spaceId, detail: { from: was?.mb ?? null, to: mb } });
  });
}
