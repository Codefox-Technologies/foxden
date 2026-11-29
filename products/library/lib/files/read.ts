/**
 * Who may read a file's bytes (design §7.5, §17): every read joins through `readableSpace`, a trashed
 * page's files are not served, and a page that does not exist, one in another organisation and one the
 * viewer cannot read all come back the same: null. A hash is never enough on its own: bytes are reached
 * through a page the viewer can read that refers to them.
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { blobs, fileTexts, pages, spaces, users, versions, type NotScannedReason, type VersionChannel } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { authorNames } from "@/lib/pages/queries";

export interface ServableBlob {
  hash: string;
  size: number;
  contentType: string;
  /** What the download is called. */
  fileName: string;
}

const servable = and(isNull(pages.trashedAt), isNotNull(versions.blobHash));

/** One version of a readable, live file page (`latest` for its newest), or null. */
export async function readableFileVersion(db: DbOrTx, viewer: Viewer, pageId: string, number: number | "latest"): Promise<(ServableBlob & { version: number; credentialFlagged: boolean }) | null> {
  const [row] = await db
    .select({ hash: blobs.hash, size: blobs.size, contentType: blobs.contentType, fileName: versions.fileName, title: pages.title, version: versions.number, credentialFlagged: versions.credentialFlagged })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .innerJoin(blobs, eq(blobs.hash, versions.blobHash))
    .where(and(eq(versions.pageId, pageId), number === "latest" ? undefined : eq(versions.number, number), servable, readableSpace(viewer)))
    .orderBy(desc(versions.number))
    .limit(1);
  if (!row) return null;
  const { title, fileName, ...rest } = row;
  return { ...rest, fileName: fileName ?? title };
}

/** The most of a file's words its own page shows; the rest is in the file. */
export const FILE_TEXT_SHOWN = 60_000;

/**
 * The words the extractor read from one version of a readable, live file page, for its own page to show where the
 * file has no viewer (a Word document). Null when the page is not the viewer's to read, the version was not scanned,
 * or it holds something shaped like a credential (§16.4: its text stays where a manager's release puts it).
 */
export async function readableFileText(db: DbOrTx, viewer: Viewer, pageId: string, number: number): Promise<{ text: string; more: boolean } | null> {
  const [row] = await db
    .select({ text: sql<string | null>`left(${fileTexts.text}, ${FILE_TEXT_SHOWN + 1})`, status: fileTexts.status, flagged: versions.credentialFlagged })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .innerJoin(fileTexts, eq(fileTexts.versionId, versions.id))
    .where(and(eq(versions.pageId, pageId), eq(versions.number, number), eq(versions.organisationId, viewer.organisationId), servable, isNull(versions.purgedAt), readableSpace(viewer)))
    .limit(1);
  if (!row || row.status !== "scanned" || row.flagged || !row.text?.trim()) return null;
  return { text: row.text.slice(0, FILE_TEXT_SHOWN), more: row.text.length > FILE_TEXT_SHOWN };
}

/** An image a readable, live doc page refers to (dropped into it, or held by one of its versions), or null. */
export async function readablePageImage(db: DbOrTx, viewer: Viewer, pageId: string, hash: string): Promise<ServableBlob | null> {
  const [row] = await db
    .select({ hash: blobs.hash, size: blobs.size, contentType: blobs.contentType })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .innerJoin(blobs, eq(blobs.hash, hash))
    .where(
      and(
        eq(pages.id, pageId),
        isNull(pages.trashedAt),
        readableSpace(viewer),
        sql`exists (select 1 from blob_refs r left join versions v on v.id = r.version_id
                     where r.hash = ${hash} and (r.page_id = ${pages.id} or v.page_id = ${pages.id}))`,
      ),
    )
    .limit(1);
  return row ? { ...row, fileName: hash } : null;
}

export type ScanState = { status: "pending" } | { status: "scanned" } | { status: "not-scanned"; reason: NotScannedReason };

export interface FileVersionRow {
  number: number;
  /** Null once purged. */
  fileName: string | null;
  size: number | null;
  contentType: string | null;
  createdAt: Date;
  channel: VersionChannel;
  note: string | null;
  name: string | null;
  authors: string[];
  credentialFlagged: boolean;
  purgedAt: Date | null;
  scan: ScanState;
}

/** A readable file page's versions, newest first, with each one's scan state. Null when the page is not readable. */
export async function fileVersions(db: DbOrTx, viewer: Viewer, pageId: string): Promise<FileVersionRow[] | null> {
  const [page] = await db.select({ id: pages.id }).from(pages).innerJoin(spaces, eq(spaces.id, pages.spaceId)).where(and(eq(pages.id, pageId), readableSpace(viewer)));
  if (!page) return null;
  const rows = await db
    .select({
      number: versions.number,
      fileName: versions.fileName,
      size: blobs.size,
      contentType: blobs.contentType,
      createdAt: versions.createdAt,
      channel: versions.channel,
      note: versions.note,
      name: versions.name,
      authorIds: versions.authorIds,
      importedAuthor: versions.importedAuthor,
      credentialFlagged: versions.credentialFlagged,
      purgedAt: versions.purgedAt,
      status: fileTexts.status,
      reason: fileTexts.reason,
    })
    .from(versions)
    .leftJoin(blobs, eq(blobs.hash, versions.blobHash))
    .leftJoin(fileTexts, eq(fileTexts.versionId, versions.id))
    .where(and(eq(versions.pageId, pageId), eq(versions.organisationId, viewer.organisationId)))
    .orderBy(desc(versions.number));
  const ids = [...new Set(rows.flatMap((r) => r.authorIds))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, ids))) : [];
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  return rows.map(({ authorIds, importedAuthor, status, reason, ...r }) => ({
    ...r,
    authors: authorNames(authorIds, importedAuthor, nameOf),
    scan: status === "scanned" ? { status } : status === "not-scanned" ? { status, reason: reason! } : { status: "pending" },
  }));
}
