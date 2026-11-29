/**
 * Where the write path meets work that lives elsewhere. Each is called at the point the spec puts it,
 * inside the write's transaction. Phase 3's hand on to their streams' files, each of
 * which keeps today's behaviour until its stream fills it.
 */
import { and, eq, inArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { jobOutbox, notifications } from "@/lib/db/schema";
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

/** §13.1: a file version's text, just written to `file_texts` by the extractor (lib/files/extract.ts), indexed in its transaction. */
export async function indexFileText(tx: Tx, file: IndexedFileText): Promise<void> {
  await indexFileVersion(tx, { organisationId: file.organisationId, versionId: file.versionId });
}

/**
 * §6.8: a doc version `insertVersion` just made, in its transaction under the page lock. Comment threads
 * re-anchor on it (lib/comments/anchor.ts). Every doc version comes through here, whatever its channel;
 * a file's or an artifact's does not (a PDF's thread belongs to one file version for good).
 */
export async function anchorVersion(tx: Tx, version: IndexedVersion): Promise<void> {
  await reanchorThreads(tx, version);
}

/** A page a move (lib/write/move.ts, §8.1) takes to another space. */
export interface MovedPage {
  organisationId: string;
  pageId: string;
  fromSpaceId: string;
  toSpaceId: string;
  /**
   * False: the move keeps only the page's latest version, and deletes the rest just after this is called
   * (they are still there to read). True: it keeps every version.
   */
  withHistory: boolean;
}

/**
 * §8.1 and phase 3: each page a move takes, in the move's transaction with every moved page locked and
 * idle, before anything of it moves or goes. Threads re-anchor on what moved or detach
 * (lib/comments/move.ts); proposals on versions left behind are superseded (lib/proposals/move.ts).
 */
export async function movedPage(tx: Tx, moved: MovedPage): Promise<void> {
  await threadsOnMove(tx, moved);
  await proposalsOnMove(tx, moved);
}

/** What a purge (§5.3) must also reach once it exists, each given the page and the text removed. */
export interface PurgeTarget {
  organisationId: string;
  pageId: string;
  text: string;
  /** Every spelling of `text` the purge removes: as given, and as it reads with markdown's escapes read. */
  spellings: string[];
  replacement: string;
}

/** Proposals and their changes that quote the text (§6.7; lib/proposals/purge.ts). */
export async function purgeProposals(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeProposalText(tx, target);
}

/** Comment quotes and bodies, and the anchors, that hold the text (§6.8; lib/comments/purge.ts). */
export async function purgeComments(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeThreadText(tx, target);
}

/**
 * Notices about the page that quote the text (§5.3, §9): every inbox entry about it (`notifications.page_id`,
 * 0030) has each spelling replaced in its title, body and context, and so does every notice mail about it
 * still waiting in the delivery lane (`library.deliver.email.notice`). A mail already sent is beyond reach,
 * as a download is. Answers how many inbox entries changed.
 */
export async function purgeNotices(tx: Tx, target: PurgeTarget): Promise<number> {
  const forms = target.spellings.filter(Boolean);
  if (forms.length === 0) return 0;
  const purged = (column: SQLWrapper, max: number) =>
    sql`left(${forms.reduce<SQL>((acc, f) => sql`replace(${acc}, ${f}, ${target.replacement})`, sql`${column}`)}, ${max})`;
  const holds = (column: SQLWrapper) => or(...forms.map((f) => sql`strpos(${column}, ${f}) > 0`))!;
  const rows = await tx
    .update(notifications)
    .set({ title: purged(notifications.title, 300), body: purged(notifications.body, 2000), context: purged(notifications.context, 200) })
    .where(
      and(
        eq(notifications.organisationId, target.organisationId),
        eq(notifications.pageId, target.pageId),
        or(holds(notifications.title), holds(sql`coalesce(${notifications.body}, '')`), holds(sql`coalesce(${notifications.context}, '')`)),
      ),
    )
    .returning({ id: notifications.id });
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
        sql`${jobOutbox.payload} ->> 'organisationId' = ${target.organisationId}`,
        sql`${jobOutbox.payload} ->> 'pageId' = ${target.pageId}`,
      ),
    );
  return rows.length;
}

/** Previews, thumbnails and extracted text derived from the page (§5.4). */
export async function purgePreviews(_tx: Tx, _target: PurgeTarget): Promise<void> {}

/** Index entries: links' context sentences and search text (§7.3, §13.1). */
export async function purgeIndex(tx: Tx, target: PurgeTarget): Promise<void> {
  await purgeIndexText(tx, target);
}

/** A purged file version's derived data beyond `file_texts` (§5.3): previews, thumbnails, index entries. */
export async function purgeFileDerived(_tx: Tx, _target: { organisationId: string; pageId: string; versionId: string; hash: string }): Promise<void> {}
