/**
 * The delivery boundary (design §8.4, §16, §17's share list): what a share, and later a
 * room item, may show of a page. Nothing that leaves through a share is read any other way.
 *
 * - **One version.** The pinned version, or for a link that follows the latest, the latest version as
 *   it stands at this view. Never the live session, another version, a proposal, a comment or another
 *   page: the caller is handed that one version's text or file and nothing else.
 * - **Only what that version references.** A doc's images are the ones its markdown shows that the
 *   page still holds; an artifact's assets are that version's. An image only a later version shows is
 *   not among them, so it answers 404 (`servesImage`, `servesAsset`).
 * - **What may not leave does not** (§16.4): a version flagged for a credential, a file not scanned (or
 *   not yet), and a purged version are refused. Each view decides again, so a version flagged after it
 *   was shared is withdrawn from then on, and comes back only if the value is removed or released.
 * - A page in the trash is not delivered, as its files are not served to members either: its shares
 *   read "withdrawn" until it is restored. The trash keeps a page a live share pins past its 30 days
 *   (`pinnedPages`, lib/write/pins.ts), so what was shared is never removed under the share.
 *
 * Nothing here decides who is asking: the share (lib/shares/visit.ts) or the room has done that, and
 * passes the organisation and the page it found.
 */
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { artifactAssets, blobRefs, blobs, fileTexts, pages, versions, type PageKind } from "@/lib/db/schema";
import { imagesShownIn } from "@/lib/files/upload";

export interface DeliveredVersion {
  id: string;
  number: number;
  name: string | null;
  createdAt: Date;
  /** A doc's text. */
  markdown: string | null;
  /** A file's or an artifact's entry blob. */
  blob: { hash: string; size: number; contentType: string } | null;
  fileName: string | null;
  /** The bytes this version may serve besides its own: a doc's images, an artifact's assets. */
  hashes: ReadonlySet<string>;
}

export interface DeliveredPage {
  id: string;
  organisationId: string;
  title: string;
  kind: PageKind;
}

/** Why nothing is served: the item is gone, it was withdrawn (purged, flagged, never scanned), or it is still being checked. */
export type NotDelivered = { ok: false; reason: "gone" | "withdrawn" | "not-ready"; why: "no-page" | "trashed" | "no-version" | "purged" | "flagged" | "not-scanned" | "pending" };

export type Delivery = { ok: true; page: DeliveredPage; version: DeliveredVersion } | NotDelivered;

/** Which version: one by id, the latest at this moment, or none (a pin whose version has gone). */
export type Pin = { versionId: string } | "latest" | null;

const refused = (reason: NotDelivered["reason"], why: NotDelivered["why"]): NotDelivered => ({ ok: false, reason, why });

export async function deliverable(db: DbOrTx, at: { organisationId: string; pageId: string }, pin: Pin): Promise<Delivery> {
  const [page] = await db
    .select({
      id: pages.id,
      organisationId: pages.organisationId,
      title: pages.title,
      kind: pages.kind,
      trashedAt: pages.trashedAt,
      // 0094: nothing of a deleted space leaves, by a room or a share, until the space is restored.
      spaceDeleted: sql<boolean>`EXISTS (SELECT 1 FROM spaces s WHERE s.id = ${pages.spaceId} AND s.deleted_at IS NOT NULL)`,
    })
    .from(pages)
    .where(and(eq(pages.organisationId, at.organisationId), eq(pages.id, at.pageId)));
  if (!page || page.spaceDeleted) return refused("gone", "no-page");
  if (page.trashedAt) return refused("withdrawn", "trashed");
  if (!pin) return refused("withdrawn", "no-version");
  const [v] = await db
    .select({
      id: versions.id,
      number: versions.number,
      name: versions.name,
      createdAt: versions.createdAt,
      markdown: versions.markdown,
      blobHash: versions.blobHash,
      fileName: versions.fileName,
      purgedAt: versions.purgedAt,
      flagged: versions.credentialFlagged,
      size: blobs.size,
      contentType: blobs.contentType,
      scan: fileTexts.status,
    })
    .from(versions)
    .leftJoin(blobs, eq(blobs.hash, versions.blobHash))
    .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
    .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), pin === "latest" ? undefined : eq(versions.id, pin.versionId)))
    .orderBy(desc(versions.number))
    .limit(1);
  if (!v) return refused("withdrawn", "no-version");
  if (v.purgedAt || (v.markdown === null && v.blobHash === null)) return refused("withdrawn", "purged");
  if (v.flagged) {
    // A file is flagged from upload until the extractor has read it (§5.4): say which it is.
    if (page.kind === "file" && v.scan === null) return refused("not-ready", "pending");
    if (page.kind === "file" && v.scan === "not-scanned") return refused("withdrawn", "not-scanned");
    return refused("withdrawn", "flagged");
  }
  const hashes = page.kind === "doc" ? await docImages(db, at, v.markdown ?? "") : page.kind === "artifact" ? await artifactHashes(db, at.organisationId, v.id) : new Set<string>();
  return {
    ok: true,
    page: { id: page.id, organisationId: page.organisationId, title: page.title, kind: page.kind },
    version: {
      id: v.id,
      number: v.number,
      name: v.name,
      createdAt: v.createdAt,
      markdown: v.markdown,
      blob: v.blobHash && v.size !== null && v.contentType ? { hash: v.blobHash, size: v.size, contentType: v.contentType } : null,
      fileName: v.fileName,
      hashes,
    },
  };
}

/** The images a doc version shows that its page still holds (dropped in, or held by one of its versions). */
async function docImages(db: DbOrTx, at: { organisationId: string; pageId: string }, markdown: string): Promise<Set<string>> {
  const shown = [...imagesShownIn(markdown)];
  if (!shown.length) return new Set();
  const held = await db
    .selectDistinct({ hash: blobRefs.hash })
    .from(blobRefs)
    .where(
      and(
        eq(blobRefs.organisationId, at.organisationId),
        inArray(blobRefs.hash, shown),
        or(eq(blobRefs.pageId, at.pageId), sql`${blobRefs.versionId} IN (SELECT id FROM versions WHERE page_id = ${at.pageId})`),
      ),
    );
  return new Set(held.map((r) => r.hash));
}

async function artifactHashes(db: DbOrTx, organisationId: string, versionId: string): Promise<Set<string>> {
  const rows = await db.select({ hash: artifactAssets.blobHash }).from(artifactAssets).where(and(eq(artifactAssets.organisationId, organisationId), eq(artifactAssets.versionId, versionId)));
  return new Set(rows.map((r) => r.hash));
}

/** The bytes behind one of a delivered doc's images, or null: one its version does not show answers 404. */
export async function deliveredBlob(db: DbOrTx, delivery: Delivery, hash: string): Promise<{ hash: string; size: number; contentType: string } | null> {
  if (!delivery.ok || !delivery.version.hashes.has(hash)) return null;
  const [b] = await db.select({ hash: blobs.hash, size: blobs.size, contentType: blobs.contentType }).from(blobs).where(eq(blobs.hash, hash));
  return b ?? null;
}

/** What an outsider reads when nothing is served. */
export const NOT_DELIVERED_WORDS: Record<NotDelivered["reason"], { title: string; hint: string }> = {
  gone: { title: "This link does not work", hint: "It may have been mistyped, or the person who shared it has stopped sharing it." },
  withdrawn: { title: "This has been withdrawn", hint: "The person who shared it has taken it back. Ask them for it again if you still need it." },
  "not-ready": { title: "Not ready yet", hint: "This is still being checked before it can be shown. Try again in a few minutes." },
};

/** What a sharer reads when the version they chose may not leave (§16.4). */
export const REFUSED_SHARE_WORDS: Record<NotDelivered["why"], string> = {
  "no-page": "That page does not exist, or you cannot open it.",
  trashed: "A page in the trash is not shared. Restore it first.",
  "no-version": "This page has no such version.",
  purged: "That version was purged, so there is nothing in it to share.",
  flagged: "That version holds something shaped like a credential, so it cannot be shared until the value is removed or a manager releases it.",
  "not-scanned": "Vulpes could not read this file, so it may hold a credential: it cannot be shared until a manager releases it.",
  pending: "Vulpes is still checking this file. Share it once that is done, in a minute or two.",
};
