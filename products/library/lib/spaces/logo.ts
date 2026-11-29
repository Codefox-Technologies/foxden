/**
 * A space's logo (0043's `space_logos`): one a manager uploads (`upload`, on screen only for now, the owner's ruling
 * 6), and one copied from its linked record (`record`: a Fennec company's brand kit, `readBrandKit`). Every
 * logo passes `readLogo` (lib/render/brand.ts), as the brand's and a room's do. The record's copy is read by the
 * delivery lane (`library.deliver.fennec.space-logo`, ../outbox/handlers/fennec.ts) when a space is linked, and again
 * when a manager asks; a space unlinked loses it. `/s/<slug>/logo` serves the one its row draws: the upload, else
 * the record's.
 */
import { and, eq } from "drizzle-orm";
import { companyGotSpace } from "@/lib/brain/listen/awaiting";
import { fennecPeer } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { audit, spaceLogos, spaces, spaceTypes } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { readBrandKit, type LookupOptions } from "@/lib/integrations/fennec/lookup";
import { logoOf } from "@/lib/integrations/fennec/rooms";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { readLogo } from "@/lib/render/brand";
import { getSpace, requireSpaceRight, type Viewer } from "./access";

export const SPACE_LOGO_JOB = "library.deliver.fennec.space-logo";

/** The logo a space's row draws, for `/s/<slug>/logo`: its upload, else its record's; null when the viewer cannot read the space or it has none. */
export async function spaceLogo(db: DbOrTx, viewer: Viewer, slug: string): Promise<{ bytes: Buffer; type: string; sha256: string } | null> {
  const space = await getSpace(db, viewer, { slug });
  if (!space) return null;
  const rows = await db.select({ source: spaceLogos.source, bytes: spaceLogos.bytes, type: spaceLogos.type, sha256: spaceLogos.sha256 }).from(spaceLogos).where(eq(spaceLogos.spaceId, space.id));
  const row = rows.find((r) => r.source === "upload") ?? rows.find((r) => r.source === "record");
  return row ? { bytes: Buffer.from(row.bytes), type: row.type, sha256: row.sha256 } : null;
}

/** A manager's logo for the space (a PNG, JPEG or WebP, read by its bytes), or null to remove it. Audited. */
export async function setSpaceLogo(db: DbOrTx, viewer: Viewer, spaceId: string, bytes: Buffer | null): Promise<void> {
  const read = bytes ? await readLogo(bytes) : null;
  if (read && !read.ok) throw new Error(read.message);
  await db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (bytes && read?.ok) {
      const values = { organisationId: viewer.organisationId, spaceId, source: "upload" as const, bytes, type: read.type, sha256: read.sha256, updatedAt: new Date() };
      await tx.insert(spaceLogos).values(values).onConflictDoUpdate({ target: [spaceLogos.spaceId, spaceLogos.source], set: values });
    } else {
      await tx.delete(spaceLogos).where(and(eq(spaceLogos.spaceId, spaceId), eq(spaceLogos.source, "upload")));
    }
    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: viewer.organisationId,
      actorId: viewer.id,
      action: bytes ? "space.logo_set" : "space.logo_removed",
      subjectKind: "space",
      subjectId: spaceId,
      detail: read?.ok ? { type: read.type, size: bytes!.length, sha256: read.sha256 } : {},
    });
  });
}

/**
 * A space's link changed (made, adopted, ended): its record's cached logo goes, and when it is linked to a Fennec
 * company and Fennec is paired, the lane reads the company's brand kit again. The calls waiting on that company's
 * space are asked about again within the hour (H3b, lib/brain/listen/awaiting.ts). In the caller's transaction.
 */
export async function linkedRecordChanged(tx: DbOrTx, organisationId: string, spaceId: string): Promise<void> {
  await tx.delete(spaceLogos).where(and(eq(spaceLogos.spaceId, spaceId), eq(spaceLogos.source, "record")));
  await askForRecordLogo(tx, organisationId, spaceId);
  await companyGotSpace(tx, organisationId, spaceId);
}

async function askForRecordLogo(tx: DbOrTx, organisationId: string, spaceId: string): Promise<boolean> {
  if (!fennecPeer()) return false;
  const [linked] = await tx
    .select({ record: spaces.linkedRecordId })
    .from(spaces)
    .innerJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.id, spaceId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  if (!linked?.record) return false;
  await enqueueDelivery(tx, SPACE_LOGO_JOB, { organisationId, spaceId }, { idempotencyKey: `space-logo:${spaceId}:${linked.record}:${Date.now()}` });
  return true;
}

/** A manager asks for the linked record's logo again. Answers whether a read was asked for (false: not linked to a Fennec company, or Fennec not paired). */
export async function refreshSpaceLogo(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<boolean> {
  await requireSpaceRight(db, viewer, spaceId, "manage");
  return askForRecordLogo(db, viewer.organisationId, spaceId);
}

/**
 * The lane's job: the space's Fennec company's brand kit, its logo kept when it passes `readLogo` and matches the
 * hash Fennec sent. Fennec answering that it has no such company, or no logo, removes the copy; Fennec unreachable
 * throws, to be tried again. A space no longer linked keeps nothing.
 */
export async function readRecordLogo(db: DbOrTx, organisationId: string, spaceId: string, opts: LookupOptions = {}): Promise<"kept" | "none"> {
  const [linked] = await db
    .select({ record: spaces.linkedRecordId })
    .from(spaces)
    .innerJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.organisationId, organisationId), eq(spaces.id, spaceId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  const drop = async () => {
    await db.delete(spaceLogos).where(and(eq(spaceLogos.spaceId, spaceId), eq(spaceLogos.source, "record")));
    return "none" as const;
  };
  if (!linked?.record) return drop();
  const kit = await readBrandKit(organisationId, linked.record, opts);
  if (!kit.ok) throw new Error(`Fennec's brand kit could not be read (${kit.why})`);
  const logo = kit.answer.found ? await logoOf(kit.answer.logo) : null;
  if (!logo) return drop();
  const values = { organisationId, spaceId, source: "record" as const, bytes: logo.logo, type: logo.logoType, sha256: logo.logoSha256, updatedAt: new Date() };
  await db.insert(spaceLogos).values(values).onConflictDoUpdate({ target: [spaceLogos.spaceId, spaceLogos.source], set: values });
  return "kept";
}
