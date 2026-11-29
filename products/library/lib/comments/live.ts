/**
 * A page's comment threads as live clients draw them (design §6.8). The collab service
 * (collab/room.ts) sends the whole list to each client as it joins (protocol type `comments`, 11), and to
 * every client again whenever it changes: a NOTIFY on `THREADS_CHANNEL` with the page id, which a write to
 * a page's threads sends in its transaction (`notifyThreads`), so it is heard at commit. Every client of a
 * page is someone who reads it, so the list is the same for all of them.
 *
 * The list is the page's open threads on its text or on the page as a whole, each with its comments, in
 * the order they were started; a resolved thread leaves it (the panel asks for those when someone shows
 * them: `resolvedThreadsAction`), and so does a thread on a suggested change (WS3's review draws those).
 * A trashed page's list is empty. Positions go with a thread only while they belong to the page's epoch.
 *
 * The channel and its notice are this file's contract with the collab service; the list is its stream's.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { AnchorKind, ThreadState } from "@/lib/db/schema";
import { threadViews } from "./read";

/** One comment as a client draws it. */
export interface LiveComment {
  id: string;
  author: { id: string; name: string };
  /** Markdown, mentions as `[@Name](mailto:address)`; empty once deleted or when withheld. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  /** It may hold a credential (§16.4): shown to people, withheld (an empty body) from an agent identity. */
  flagged: boolean;
}

/** One thread as a client draws it. */
export interface LiveThread {
  id: string;
  kind: AnchorKind;
  /** A text thread's passage, with its context (lib/comments/quote.ts); null for any other kind, or withheld. */
  quote: string | null;
  before: string;
  after: string;
  pdfPage: number | null;
  /** Where the passage is in the live doc now, while these belong to the page's epoch (lib/comments/positions.ts). */
  positions: { start: string; end: string } | null;
  state: ThreadState;
  /** The version the page was at when the thread was made (for a PDF's page, the file version it is on). */
  version: number | null;
  /** The last version its quote was found in. */
  anchoredVersion: number | null;
  createdBy: { id: string; name: string };
  createdAt: string;
  resolved: { by: string; at: string } | null;
  comments: LiveComment[];
}

/** The NOTIFY channel for a change to a page's threads; the payload is the page id. */
export const THREADS_CHANNEL = "library_threads";

/** Tells every collab process with the page open that its threads changed, at commit. */
export async function notifyThreads(tx: DbOrTx, pageId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${THREADS_CHANNEL}, ${pageId})`);
}

/** The page's threads for its live clients, in the order they are drawn. */
export async function liveThreads(db: DbOrTx, pageId: string): Promise<LiveThread[]> {
  return threadViews(db, pageId, { resolved: false, kinds: ["text", "page"], live: true });
}
