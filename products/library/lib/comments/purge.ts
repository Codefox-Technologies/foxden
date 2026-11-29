/**
 * A purge (design §5.3) and comments: called by the write path's `purgeComments` seam (lib/write/seams.ts)
 * in the purge's transaction, after the versions and the live doc's log are rewritten. Every quote, its
 * context and every comment body on the page holding the purged text has it replaced (resolved threads and
 * deleted comments too), and each credential flag is worked out again from what is left. The purge's new
 * epoch drops every live position, so each open thread's quote is found again in what the page now holds.
 */
import { and, eq, inArray, or, sql, type SQLWrapper } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { comments, commentThreads } from "@/lib/db/schema";
import type { PurgeTarget } from "@/lib/write/seams";
import { placeOnCurrent } from "./anchor";
import { notifyThreads } from "./live";
import { CONTEXT_CHARS } from "./quote";
import { holdsCredential } from "./scan";

export async function purgeThreadText(tx: Tx, target: PurgeTarget): Promise<void> {
  const forms = target.spellings.filter(Boolean);
  const scrub = (s: string) => forms.reduce((acc, f) => acc.replaceAll(f, target.replacement), s);
  const holds = (column: SQLWrapper) => or(...forms.map((f) => sql`strpos(coalesce(${column}, ''), ${f}) > 0`))!;
  const page = and(eq(commentThreads.organisationId, target.organisationId), eq(commentThreads.pageId, target.pageId));

  const all = await tx.select({ id: commentThreads.id }).from(commentThreads).where(page);
  if (all.length === 0) return;
  if (forms.length > 0) {
    const quoting = await tx.select().from(commentThreads).where(and(page, or(holds(commentThreads.quote), holds(commentThreads.quoteBefore), holds(commentThreads.quoteAfter))));
    for (const t of quoting) {
      const quote = t.quote === null ? null : scrub(t.quote);
      // The context keeps its length: the characters nearest the quote.
      const before = scrub(t.quoteBefore).slice(-CONTEXT_CHARS);
      const after = scrub(t.quoteAfter).slice(0, CONTEXT_CHARS);
      await tx
        .update(commentThreads)
        .set({ quote, quoteBefore: before, quoteAfter: after, credentialFlagged: holdsCredential(quote, before, after), updatedAt: new Date() })
        .where(eq(commentThreads.id, t.id));
    }
    const saying = await tx
      .select({ id: comments.id, body: comments.body })
      .from(comments)
      .where(and(inArray(comments.threadId, all.map((t) => t.id)), holds(comments.body)));
    for (const c of saying) {
      const body = scrub(c.body);
      await tx.update(comments).set({ body, credentialFlagged: holdsCredential(body) }).where(eq(comments.id, c.id));
    }
  }
  // The epoch moved on: no position from before it means anything.
  await tx.update(commentThreads).set({ anchorStart: null, anchorEnd: null, anchorEpoch: null }).where(and(page, sql`${commentThreads.anchorStart} IS NOT NULL`));
  await placeOnCurrent(tx, target.pageId);
  await notifyThreads(tx, target.pageId);
}
