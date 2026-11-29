/**
 * Placing text threads (design §6.8): where a thread on a doc's passage is, decided on the server under the
 * page lock, by one rule (`findAnchor`, ./quote.ts) the browser shares. It never guesses: a thread keeps its
 * live positions while the text between them still equals its quote; otherwise its quote is found again,
 * and a quote found once is anchored there, while one found twice or gone is detached (shown at the end of
 * the doc, with a link to the last version it was found in).
 *
 * - **At every doc version** (`reanchorThreads`, called by the write path's `anchorVersion` seam in
 *   `insertVersion`'s transaction): a session's cut is the live doc itself, so positions are checked
 *   against it. A write from outside on a live page is merged into the session just after this
 *   (lib/write/write.ts), so its threads are found in the text the live doc is about to hold (the same
 *   block merge, run here first), and their positions are left as hints a browser checks for itself. On an
 *   idle page the version is the text.
 * - **A thread just made** (`placeNewThread`): in the live doc (the browser's positions if they still hold
 *   its quote, else the quote found once), or in the version named, or in the latest version.
 * - **After a purge, or a thread reopened** (`placeOnCurrent`): found again in what the page holds now.
 *
 * Only open threads are placed (`LIBRARY_THREADS_PER_PAGE` bounds them); a resolved one is placed again
 * when it is reopened. A change is announced to live clients (`notifyThreads`).
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import type { Tx } from "@/lib/db/client";
import { commentThreads, docState, versions } from "@/lib/db/schema";
import { docToMarkdown, markdownToDoc } from "@/lib/doc/codec";
import type { DocState } from "@/lib/doc/log";
import { readLiveDoc } from "@/lib/write/doc";
import { mergeBlocks } from "@/lib/write/merge";
import type { IndexedVersion } from "@/lib/write/seams";
import { notifyThreads } from "./live";
import { liveText, passageAt, positionsFor, type LiveText } from "./positions";
import { findAnchor, plainText, quoteAt, type Found } from "./quote";

type Row = typeof commentThreads.$inferSelect;
type Placement = Pick<Row, "state" | "anchoredVersion" | "anchorStart" | "anchorEnd" | "anchorEpoch" | "quoteBefore" | "quoteAfter">;

/** The text threads are placed in. */
interface Where {
  text: string;
  /** The live doc, when `text` is its text: positions are checked and made in it. */
  live: LiveText | null;
  epoch: number;
  /** The version `text` is, if it is one. */
  version: number | null;
  /** A version to credit when `text` is not one (a write about to be merged into a session). */
  also?: { number: number; text: string } | null;
}

const textOf = (markdown: string) => plainText(markdownToDoc(markdown)).text;

/** Where one thread is in `at`. */
function place(t: Row, at: Where): Placement {
  const quote = t.quote!;
  const anchored = (r: { start: number; end: number }, positions: { start: string; end: string } | null): Placement => {
    const ctx = quoteAt(at.text, r.start, r.end);
    const found = at.version ?? (at.also && findAnchor(at.also.text, quote, ctx.before, ctx.after).found === "one" ? at.also.number : null);
    return {
      state: "anchored",
      anchoredVersion: found ?? t.anchoredVersion,
      anchorStart: positions?.start ?? null,
      anchorEnd: positions?.end ?? null,
      anchorEpoch: positions ? at.epoch : null,
      quoteBefore: ctx.before,
      quoteAfter: ctx.after,
    };
  };
  const current = t.anchorStart && t.anchorEnd && t.anchorEpoch === at.epoch ? { start: t.anchorStart, end: t.anchorEnd } : null;
  if (at.live && current) {
    const held = passageAt(at.live, current, quote);
    if (held) return anchored(held, current);
  }
  const f = findAnchor(at.text, quote, t.quoteBefore, t.quoteAfter);
  if (f.found !== "one") return { state: "detached", anchoredVersion: t.anchoredVersion, anchorStart: null, anchorEnd: null, anchorEpoch: null, quoteBefore: t.quoteBefore, quoteAfter: t.quoteAfter };
  // Outside the live doc, the positions it had stay as a hint: a browser draws by them only while they hold something.
  return anchored(f, at.live ? positionsFor(at.live, f.start, f.end) : current);
}

/**
 * Places each thread and writes what changed in one statement (a page may hold `LIBRARY_THREADS_PER_PAGE`
 * of them, and this runs under its lock); tells live clients when anything did.
 */
async function placeAll(tx: Tx, pageId: string, threads: Row[], at: Where): Promise<void> {
  const changed = threads.flatMap((t) => {
    const next = place(t, at);
    return (Object.keys(next) as Array<keyof Placement>).every((k) => next[k] === t[k]) ? [] : [{ id: t.id, ...next }];
  });
  if (changed.length === 0) return;
  await tx.execute(sql`
    UPDATE comment_threads AS t
       SET state = v.state, anchored_version = v."anchoredVersion", anchor_start = v."anchorStart", anchor_end = v."anchorEnd",
           anchor_epoch = v."anchorEpoch", quote_before = v."quoteBefore", quote_after = v."quoteAfter", updated_at = now()
      FROM jsonb_to_recordset(${JSON.stringify(changed)}::jsonb)
           AS v(id text, state text, "anchoredVersion" integer, "anchorStart" text, "anchorEnd" text, "anchorEpoch" integer, "quoteBefore" text, "quoteAfter" text)
     WHERE t.id = v.id AND t.page_id = ${pageId}`);
  await notifyThreads(tx, pageId);
}

/** The page's open text threads, oldest first, as many as a page may hold. */
async function openTextThreads(tx: Tx, pageId: string, ids?: string[]): Promise<Row[]> {
  return tx
    .select()
    .from(commentThreads)
    .where(and(eq(commentThreads.pageId, pageId), eq(commentThreads.anchorKind, "text"), isNull(commentThreads.resolvedAt), ids ? inArray(commentThreads.id, ids) : undefined))
    .orderBy(asc(commentThreads.createdAt), asc(commentThreads.id))
    .limit(togetherSettings().threadsPerPage);
}

async function versionMarkdown(tx: Tx, pageId: string, number: number | null): Promise<string | null> {
  if (number === null) return null;
  const [row] = await tx.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number)));
  return row?.markdown ?? null;
}

async function pageState(tx: Tx, pageId: string) {
  const [row] = await tx.select({ state: docState.state, epoch: docState.epoch, baseVersion: docState.baseVersion }).from(docState).where(eq(docState.pageId, pageId));
  return row ?? null;
}

/** Every open text thread of the page, placed on a doc version just made (the write path's `anchorVersion`). */
export async function reanchorThreads(tx: Tx, version: IndexedVersion): Promise<void> {
  const threads = await openTextThreads(tx, version.pageId);
  if (threads.length === 0) return;
  const text = textOf(version.markdown);
  const state = await pageState(tx, version.pageId);
  let at: Where = { text, live: null, epoch: state?.epoch ?? 0, version: version.number };
  if (state && state.state !== "idle") {
    const live = liveText(await readLiveDoc(tx, version.pageId));
    if (live && live.plain.text === text) at = { ...at, live };
    else if (live) {
      // A write from outside, merged into the session next: the text the live doc is about to hold.
      const base = (await versionMarkdown(tx, version.pageId, state.baseVersion)) ?? "";
      const merged = mergeBlocks(base, docToMarkdown(live.doc), version.markdown).markdown;
      at = { text: textOf(merged), live: null, epoch: at.epoch, version: null, also: { number: version.number, text } };
    }
  }
  await placeAll(tx, version.pageId, threads, at);
}

/** What the page holds now: its live doc while it has a session, else its latest version. */
async function currentWhere(tx: Tx, pageId: string): Promise<Where | null> {
  const state = await pageState(tx, pageId);
  const [latest] = await tx.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  const latestText = latest?.markdown != null ? textOf(latest.markdown) : null;
  const epoch = state?.epoch ?? 0;
  if (state && state.state !== "idle") {
    const live = liveText(await readLiveDoc(tx, pageId));
    if (live) return { text: live.plain.text, live, epoch, version: latestText === live.plain.text ? latest!.number : null, also: latest && latestText !== null ? { number: latest.number, text: latestText } : null };
  }
  return latestText === null ? null : { text: latestText, live: null, epoch, version: latest!.number };
}

/** Open text threads (all of the page's, or these) found again in what the page holds now: after a purge, or a reopen. */
export async function placeOnCurrent(tx: Tx, pageId: string, ids?: string[]): Promise<void> {
  const threads = await openTextThreads(tx, pageId, ids);
  if (threads.length === 0) return;
  const at = await currentWhere(tx, pageId);
  if (at) await placeAll(tx, pageId, threads, at);
}

export interface NewTextAnchor {
  quote: string;
  before?: string;
  after?: string;
  /** Find it in this version of the doc (an agent quoting the version it read), not what the page holds now. */
  version?: number | null;
  /** Where a browser's selection is in its live doc (lib/comments/positions.ts). */
  positions?: { start: string; end: string } | null;
}

export type NewPlacement =
  | { ok: true; version: number | null; values: Placement & { quote: string } }
  | { ok: false; found: Exclude<Found["found"], "one">; count: number }
  | { ok: false; found: "no-version" };

/** Where a thread about to be made sits, under the page lock the caller holds. */
export async function placeNewThread(tx: Tx, state: DocState, pageId: string, anchor: NewTextAnchor): Promise<NewPlacement> {
  const miss = (f: Exclude<Found, { found: "one" }>): NewPlacement => ({ ok: false, found: f.found, count: f.found === "many" ? f.count : 0 });
  const made = (version: number | null, at: Where, r: { start: number; end: number }, positions: { start: string; end: string } | null): NewPlacement => {
    const ctx = quoteAt(at.text, r.start, r.end);
    return {
      ok: true,
      version,
      values: { quote: ctx.quote, state: "anchored", anchoredVersion: at.version, anchorStart: positions?.start ?? null, anchorEnd: positions?.end ?? null, anchorEpoch: positions ? at.epoch : null, quoteBefore: ctx.before, quoteAfter: ctx.after },
    };
  };
  const [latest] = await tx.select({ number: versions.number }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  if (anchor.version != null) {
    const markdown = await versionMarkdown(tx, pageId, anchor.version);
    if (markdown === null) return { ok: false, found: "no-version" };
    const at: Where = { text: textOf(markdown), live: null, epoch: state.epoch, version: anchor.version };
    const f = findAnchor(at.text, anchor.quote, anchor.before, anchor.after);
    return f.found === "one" ? made(anchor.version, at, f, null) : miss(f);
  }
  if (state.state !== "idle") {
    const live = liveText(await readLiveDoc(tx, pageId));
    if (live) {
      const at: Where = { text: live.plain.text, live, epoch: state.epoch, version: null };
      const held = anchor.positions ? passageAt(live, anchor.positions, anchor.quote) : null;
      if (held) return made(state.baseVersion, at, held, anchor.positions!);
      const f = findAnchor(at.text, anchor.quote, anchor.before, anchor.after);
      return f.found === "one" ? made(state.baseVersion, at, f, positionsFor(live, f.start, f.end)) : miss(f);
    }
  }
  const markdown = latest ? await versionMarkdown(tx, pageId, latest.number) : "";
  const at: Where = { text: textOf(markdown ?? ""), live: null, epoch: state.epoch, version: latest?.number ?? null };
  const f = findAnchor(at.text, anchor.quote, anchor.before, anchor.after);
  return f.found === "one" ? made(latest?.number ?? null, at, f, null) : miss(f);
}
