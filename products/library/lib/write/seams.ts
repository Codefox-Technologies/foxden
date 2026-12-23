/** Each is called inside the write's transaction. */
import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { inboxNotices, jobOutbox } from "@/lib/db/schema";
import { reanchorThreads } from "@/lib/comments/anchor";
import { threadsOnMove } from "@/lib/comments/move";
import { purgeThreadText } from "@/lib/comments/purge";
import { proposalsOnMove } from "@/lib/proposals/move";
import { purgeProposalText } from "@/lib/proposals/purge";
import { indexDocVersion, indexFileVersion, purgeIndexText } from "@/lib/search/index";

export interface IndexedVersion {
  id: string;
  organisationId: string;
  pageId: string;
  number: number;
  markdown: string;
}

/** §6.5 point 3, §7.3: the links and search index rewritten from a page's new version (lib/search/index.ts). */
export async function indexVersion(tx: Tx, version: IndexedVersion): Promise<void> {
  await indexDocVersion(tx, version);
}

export interface IndexedFileText {
  organisationId: string;
  pageId: string;
  versionId: string;
  version: number;
  status: "scanned" | "not-scanned";
  /** The extracted text (credential values replaced by a marker), null when not scanned. */
  text: string | null;
}

/** A file version's text, just written to `file_texts` by the extractor (lib/files/extract.ts), indexed in its transaction. */
export async function indexFileText(tx: Tx, file: IndexedFileText): Promise<void> {
  await indexFileVersion(tx, { organisationId: file.organisationId, versionId: file.versionId });
}

/**
 * Under the page lock. A file's or an artifact's version does not come through here: a PDF's thread
 * belongs to one file version for good.
 */
export async function anchorVersion(tx: Tx, version: IndexedVersion): Promise<void> {
  await reanchorThreads(tx, version);
}

/** A page a move (lib/write/move.ts) takes to another space. */
export interface MovedPage {
  organisationId: string;
  pageId: string;
  fromSpaceId: string;
  toSpaceId: string;
  /** False: the versions a move drops are deleted just after this is called, so they are still there to read. */
  withHistory: boolean;
}

/** With every moved page locked and idle, before anything of it moves or goes. */
export async function movedPage(tx: Tx, moved: MovedPage): Promise<void> {
  await threadsOnMove(tx, moved);
  await proposalsOnMove(tx, moved);
}

/** What a purge must also reach once it exists, each given the page and the text removed. */
export interface PurgeTarget {
  organisationId: string;
  pageId: string;
  text: string;
  /** Every spelling of `text` the purge removes: as given, and as it reads with markdown's escapes read. */
  spellings: string[];
  replacement: string;
}

/** Proposals and their changes that quote the text (lib/proposals/purge.ts). */
export async function purgeProposals(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeProposalText(tx, target);
}

/** Comment quotes and bodies, and the anchors, that hold the text (lib/comments/purge.ts). */
export async function purgeComments(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeThreadText(tx, target);
}

/**
 * A notice carries no page id, so it is about the page when it links to it or to a share of it. Mails
 * still waiting in the delivery lane are rewritten too; one already sent is beyond reach.
 */
export async function purgeNotices(tx: Tx, target: PurgeTarget): Promise<number> {
  const forms = target.spellings.filter(Boolean);
  if (forms.length === 0) return 0;
  const purged = (column: SQLWrapper, max: number) =>
    sql`left(${forms.reduce<SQL>((acc, f) => sql`replace(${acc}, ${f}, ${target.replacement})`, sql`${column}`)}, ${max})`;
  const holds = (column: SQLWrapper) => or(...forms.map((f) => sql`strpos(${column}, ${f}) > 0`))!;
  // Where a notice opens says what it is about: the page, or a share of it.
  const aboutPage = (href: SQLWrapper) =>
    or(
      sql`${href} ~ ${`^/p/${target.pageId}([/?#]|$)`}`,
      sql`${href} IN (SELECT '/shared/' || id FROM shares WHERE organisation_id = ${target.organisationId} AND page_id = ${target.pageId})`,
    )!;
  const rows = await tx
    .update(inboxNotices)
    .set({ title: purged(inboxNotices.title, 300), body: purged(inboxNotices.body, 2000) })
    .where(
      and(
        aboutPage(inboxNotices.href),
        or(holds(inboxNotices.title), holds(sql`coalesce(${inboxNotices.body}, '')`)),
      ),
    )
    .returning({ id: inboxNotices.id });
  // The same words, waiting to be mailed.
  const field = (name: string, max: number) =>
    sql`CASE WHEN jsonb_typeof(${jobOutbox.payload} -> ${name}) = 'string' THEN to_jsonb(${purged(sql`${jobOutbox.payload} ->> ${name}`, max)}) ELSE ${jobOutbox.payload} -> ${name} END`;
  await tx
    .update(jobOutbox)
    .set({ payload: sql`${jobOutbox.payload} || jsonb_build_object('title', ${field("title", 300)}, 'body', ${field("body", 2000)})` })
    .where(
      and(
        eq(jobOutbox.kind, "library.deliver.email.notice"),
        inArray(jobOutbox.status, ["pending", "failed"]),
        aboutPage(sql`${jobOutbox.payload} ->> 'href'`),
      ),
    );
  return rows.length;
}

/** Previews, thumbnails and extracted text derived from the page. */
export async function purgePreviews(_tx: Tx, _target: PurgeTarget): Promise<void> {}

/** Index entries: links' context sentences and search text. */
export async function purgeIndex(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeIndexText(tx, target);
}

/** A purged file version's derived data beyond `file_texts`: previews, thumbnails, index entries. */
export async function purgeFileDerived(_tx: Tx, _target: { organisationId: string; pageId: string; versionId: string; hash: string }): Promise<void> {}
