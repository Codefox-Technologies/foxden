/**
 * Upload quotas per space (design §15.4, §19: "content addressing stores each file once; quotas are
 * per space"). The operator sets the default (`LIBRARY_SPACE_QUOTA_MB`, 0 for none); an admin may give
 * a space its own (`spaces.upload_quota_mb`, here and over MCP). An upload that would take a space past
 * its quota is refused, before anything refers to its bytes, with what the space uses and what its
 * quota is, the same words in the browser and over MCP.
 *
 * **How a space's use is counted:** the size of every distinct file its pages hold, once per space:
 * each file version, each image a doc holds or a version uses, in the trash too until the trash's final
 * removal takes it, and never a purged one (its reference is gone). The same bytes twice in one space
 * count once, so a second upload of the same PDF costs that space nothing (§5.1). The same bytes in
 * another space count there as well. Why per space, though the store keeps them once for the install:
 * a quota is about what a space holds, so it must not change when another space uploads, purges or
 * moves the same file, and a space that is exported or moved out takes all of its bytes with it.
 * And a discount for bytes held elsewhere would tell an uploader that a file they cannot see is in a
 * space they cannot read (§7.5).
 *
 * Imports and mirrors (an operator's or an admin's runs) are not held to it: a quota limits what
 * people and agents upload, and a space an import fills past it takes no upload until it is under.
 *
 * Concurrent uploads to one space are serialised on a lock of the space's own (`QUOTA_LOCK`), taken
 * after the page lock where there is one, after the space's tree lock where a page is made, and before
 * the row lock `holdBlob` takes on the bytes: the order an upload, an artifact and a template copy all
 * take them in.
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

/** What a space's files take, in bytes, as its quota counts them (above). */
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
  /** Whether the space has its own, rather than the install's default. */
  own: boolean;
  /** Its own, in MB, as an admin set it; null for the install's default. */
  ownMb: number | null;
}

/** A space's use and quota, for its settings and MCP's list_spaces; the caller has checked the viewer reads it. */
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

/**
 * In the transaction that will refer to a stored blob from the space: refused when the bytes are new to
 * the space and would take it past its quota. Takes the space's quota lock until the transaction ends.
 */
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
