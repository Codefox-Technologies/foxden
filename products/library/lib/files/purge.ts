/**
 * Purge of a file version, or of an image in a doc: only an active admin, with a reason, recorded in
 * `audit`, in one transaction under the page lock inside `SET LOCAL library.purge = 'on'` (the versions
 * trigger refuses it otherwise).
 * A purged version loses its bytes' reference, its text, its derived data and unused download links; the
 * row stays with `purged_at`, so the history keeps its numbers. An image is no longer served. The page is
 * indexed again, and a share or room item pinned to what went is withdrawn (`withdrawPurged`). The bytes
 * go through the sweeper once nothing else refers to them, and the answer lists other pages holding them
 * that the admin can read. It cannot reach downloads already made, nor backups until they age out.
 * A person's alone: no tool calls this or `removeOldVersion`.
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { audit, blobRefs, fileTexts, pages, spaces, transferLinks, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { fileVersions } from "./read";
import { MAX_RELEASE_REASON } from "./release";
import { indexFileVersion } from "@/lib/search/index";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { withdrawPurged } from "@/lib/write/pins";
import { purgeFileDerived } from "@/lib/write/seams";

export interface FilePurgeInput {
  actorId: string;
  organisationId: string;
  pageId: string;
  versions: number[];
  /** A doc's images to purge, by hash (the `<hash>` of its `/api/pages/<id>/images/<hash>` links). */
  images?: string[];
  reason: string;
}

interface SamePage {
  pageId: string;
  title: string;
  spaceName: string;
  /** The versions there holding the bytes; empty when the page holds them itself (an image in a doc). */
  versions: number[];
}

export type FilePurgeResult =
  | { ok: true; versions: number[]; hashes: string[]; elsewhere: SamePage[] }
  | { ok: false; reason: "forbidden" | "not-found" | "no-reason" | "not-a-file" };

export async function purgeFileVersions(input: FilePurgeInput, db: Db = getDb()): Promise<FilePurgeResult> {
  if (!input.reason.trim()) return { ok: false, reason: "no-reason" };
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.actorId), eq(users.organisationId, input.organisationId), eq(users.role, "admin"), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (!admin) return { ok: false, reason: "forbidden" };
  // Not a space right: an admin purges in any space of their organisation, trashed pages too.
  const [page] = await db.select({ kind: pages.kind }).from(pages).where(and(eq(pages.id, input.pageId), eq(pages.organisationId, input.organisationId)));
  if (!page) return { ok: false, reason: "not-found" };
  if (page.kind === "artifact") return { ok: false, reason: "not-a-file" };

  return withPageLock(db, input.pageId, async (tx): Promise<FilePurgeResult> => {
    await tx.execute(sql`SET LOCAL library.purge = 'on'`);
    const chosen = input.versions.length
      ? await tx
          .select({ id: versions.id, number: versions.number, hash: versions.blobHash })
          .from(versions)
          .where(and(eq(versions.pageId, input.pageId), inArray(versions.number, input.versions), isNotNull(versions.blobHash)))
          .for("update")
      : [];
    for (const v of chosen) {
      await tx.delete(blobRefs).where(eq(blobRefs.versionId, v.id));
      await tx.delete(fileTexts).where(eq(fileTexts.versionId, v.id));
      await tx.update(versions).set({ blobHash: null, fileName: null, purgedAt: sql`now()`, credentialFlagged: false }).where(eq(versions.id, v.id));
      await purgeFileDerived(tx, { organisationId: input.organisationId, pageId: input.pageId, versionId: v.id, hash: v.hash! });
    }
    const images = input.images?.length
      ? await tx
          .delete(blobRefs)
          .where(
            and(
              inArray(blobRefs.hash, input.images),
              sql`(${blobRefs.pageId} = ${input.pageId} OR ${blobRefs.versionId} IN (SELECT id FROM versions WHERE page_id = ${input.pageId}))`,
            ),
          )
          .returning({ hash: blobRefs.hash })
      : [];
    const purged = chosen.map((v) => v.number).sort((a, b) => a - b);
    if (purged.length) {
      await tx
        .delete(transferLinks)
        .where(and(eq(transferLinks.pageId, input.pageId), eq(transferLinks.direction, "download"), inArray(transferLinks.version, purged), isNull(transferLinks.usedAt)));
    }
    if (purged.length && page.kind === "file") {
      const [latest] = await tx.select({ id: versions.id }).from(versions).where(eq(versions.pageId, input.pageId)).orderBy(desc(versions.number)).limit(1);
      await indexFileVersion(tx, { organisationId: input.organisationId, versionId: latest!.id });
    }
    await withdrawPurged(tx, { organisationId: input.organisationId, pageId: input.pageId, versions: purged, images: [...new Set(images.map((i) => i.hash))].sort() });
    const hashes = [...new Set([...chosen.map((v) => v.hash!), ...images.map((i) => i.hash)])].sort();
    const viewer: Viewer = { id: input.actorId, organisationId: input.organisationId, role: "admin" };
    const elsewhere = hashes.length ? await pagesHolding(tx, viewer, hashes) : [];

    await tx.insert(audit).values({
      id: newId("aud"),
      organisationId: input.organisationId,
      actorId: input.actorId,
      action: "purge",
      subjectKind: "page",
      subjectId: input.pageId,
      reason: input.reason.trim(),
      detail: { kind: "file", versions: purged, hashes, elsewhere: elsewhere.map((p) => p.pageId) },
    });
    return { ok: true, versions: purged, hashes, elsewhere };
  });
}

export type VersionRemoved = { ok: true; elsewhere: SamePage[] } | { ok: false; message: string };

/**
 * The latest is never removed here: it is what the page, its links and its search show. That is asked
 * before the purge, which would record itself even with nothing to remove.
 */
export async function removeOldVersion(db: Db, viewer: Viewer, input: { pageId: string; version: number; reason: string }): Promise<VersionRemoved> {
  const refused = (message: string): VersionRemoved => ({ ok: false, message });
  if (viewer.role !== "admin") return refused("Only a manager of the organisation removes a version.");
  const reason = input.reason.replace(/\s+/g, " ").trim();
  if (!reason) return refused("Say why it is removed: the reason is kept in the audit.");
  if (reason.length > MAX_RELEASE_REASON) return refused(`A reason is at most ${MAX_RELEASE_REASON} characters.`);
  // A version with no size has no file: one removed already, or a page that is not a file.
  const held = ((await fileVersions(db, viewer, input.pageId)) ?? []).filter((v) => v.size !== null);
  if (!held.some((v) => v.number === input.version)) return refused("There is no such version to remove: it may have been removed already.");
  if (held[0]!.number === input.version) return refused("This is the latest version. Upload a new copy first, then remove this one.");
  const purged = await purgeFileVersions({ actorId: viewer.id, organisationId: viewer.organisationId, pageId: input.pageId, versions: [input.version], reason }, db);
  if (!purged.ok) return refused(purged.reason === "forbidden" ? "Only a manager of the organisation removes a version." : "There is no such version to remove.");
  if (!purged.versions.length) return refused("There is no such version to remove: it may have been removed already.");
  return { ok: true, elsewhere: purged.elsewhere };
}

/** Every page the admin can read still holding any of the hashes, by a version or by itself (one they cannot read is not named). */
async function pagesHolding(tx: Tx, viewer: Viewer, hashes: string[]): Promise<SamePage[]> {
  const rows = await tx
    .select({ pageId: pages.id, title: pages.title, spaceName: spaces.name, number: versions.number })
    .from(blobRefs)
    .leftJoin(versions, eq(versions.id, blobRefs.versionId))
    .innerJoin(pages, sql`${pages.id} = coalesce(${blobRefs.pageId}, ${versions.pageId})`)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(blobRefs.organisationId, viewer.organisationId), inArray(blobRefs.hash, hashes), readableSpace(viewer)));
  const byPage = new Map<string, SamePage>();
  for (const r of rows) {
    const p = byPage.get(r.pageId) ?? { pageId: r.pageId, title: r.title, spaceName: r.spaceName, versions: [] };
    if (r.number !== null && !p.versions.includes(r.number)) p.versions.push(r.number);
    byPage.set(r.pageId, p);
  }
  return [...byPage.values()].map((p) => ({ ...p, versions: p.versions.sort((a, b) => a - b) }));
}
