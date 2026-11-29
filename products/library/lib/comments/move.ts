/**
 * A page moved to another space (design §8.1), and its threads: called by the write path's `movedPage`
 * seam (lib/write/seams.ts) for each moved page, in the move's transaction under the page lock, before a
 * move without its history deletes the versions it leaves behind. With its history, nothing changes.
 * Without it, only the latest version goes, and the page's log is rewritten from it (a new epoch):
 *
 * - a thread on a passage drops its positions and is found again in the latest version (anchored there),
 *   or is detached;
 * - a thread on a PDF's page of an earlier version is detached, its version gone with the history;
 * - any version a thread names that does not move is forgotten (null): a link to it would lead nowhere.
 */
import { and, desc, eq, lt } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { commentThreads, versions } from "@/lib/db/schema";
import { markdownToDoc } from "@/lib/doc/codec";
import type { MovedPage } from "@/lib/write/seams";
import { findAnchor, plainText, quoteAt } from "./quote";

export async function threadsOnMove(tx: Tx, moved: MovedPage): Promise<void> {
  if (moved.withHistory) return;
  const page = and(eq(commentThreads.organisationId, moved.organisationId), eq(commentThreads.pageId, moved.pageId));
  const [latest] = await tx.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, moved.pageId)).orderBy(desc(versions.number)).limit(1);
  if (!latest) return;
  const text = latest.markdown === null ? null : plainText(markdownToDoc(latest.markdown)).text;

  for (const t of await tx.select().from(commentThreads).where(and(page, eq(commentThreads.anchorKind, "text")))) {
    const f = text === null ? ({ found: "none" } as const) : findAnchor(text, t.quote!, t.quoteBefore, t.quoteAfter);
    const ctx = f.found === "one" ? quoteAt(text!, f.start, f.end) : { before: t.quoteBefore, after: t.quoteAfter };
    await tx
      .update(commentThreads)
      .set({
        state: f.found === "one" ? "anchored" : "detached",
        anchoredVersion: f.found === "one" ? latest.number : t.anchoredVersion !== null && t.anchoredVersion < latest.number ? null : t.anchoredVersion,
        version: t.version !== null && t.version < latest.number ? null : t.version,
        anchorStart: null,
        anchorEnd: null,
        anchorEpoch: null,
        quoteBefore: ctx.before,
        quoteAfter: ctx.after,
        updatedAt: new Date(),
      })
      .where(eq(commentThreads.id, t.id));
  }
  // A PDF's page on a version left behind, and any other thread naming one.
  await tx
    .update(commentThreads)
    .set({ state: "detached", version: null, updatedAt: new Date() })
    .where(and(page, eq(commentThreads.anchorKind, "pdf-page"), lt(commentThreads.version, latest.number)));
  await tx.update(commentThreads).set({ version: null, updatedAt: new Date() }).where(and(page, lt(commentThreads.version, latest.number)));
}
