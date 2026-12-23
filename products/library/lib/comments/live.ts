/**
 * A page's open threads as live clients draw them, sent whole on joining and again on a NOTIFY on
 * `THREADS_CHANNEL`, which a write sends in its transaction. Every client of a page reads it, so the list
 * is the same for all. A thread on a suggested change is not in it, and a trashed page's list is empty.
 * Positions go with a thread only while they belong to the page's epoch.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { AnchorKind, ThreadState } from "@/lib/db/schema";
import { threadViews } from "./read";

export interface LiveComment {
  id: string;
  author: { id: string; name: string };
  /** Markdown, mentions as `[@Name](mailto:address)`; empty once deleted or when withheld. */
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  /** It may hold a credential: shown to people, withheld (an empty body) from an agent identity. */
  flagged: boolean;
}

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

export async function liveThreads(db: DbOrTx, pageId: string): Promise<LiveThread[]> {
  return threadViews(db, pageId, { resolved: false, kinds: ["text", "page"], live: true });
}
