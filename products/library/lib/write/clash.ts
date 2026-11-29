/**
 * Clashes (design §6.6): passages where an outside write and unsaved live edits disagree.
 *
 * **What the live doc holds during a clash.** The merged doc: every clean change from both sides
 * applied, and each clashing passage holding its LIVE side, untouched, so nobody's typing moves under
 * them. The incoming side is safe twice over: the whole write is the version the base moved to, and
 * each passage's incoming text is held in its clash row beside the base's and the live side's. One
 * row per passage, so each is resolved on its own; the last one resolved returns the page to live.
 *
 * **Where a passage is.** People keep typing during a clash, so a passage is anchored by Yjs relative
 * positions on the doc's top-level fragment (its first block, and the end of its last), which move
 * with the text. A client can resolve them against its own copy to draw the passage inline. A
 * passage whose blocks were all deleted collapses to the point where it was. The fragment's empty
 * paragraphs are no blocks (markdown cannot hold them, `merge.ts`): block indices count past them,
 * so one typed above a passage never moves it.
 *
 * A clash is resolved by keeping the live side, taking the incoming side, or writing text of one's
 * own; the last two go through the log, so every open editor sees them. An edit that types the
 * passage into agreement with the incoming side resolves it too (`resolveAgreedClashes`).
 *
 * **Who hears of it.** Every change to a page's open clashes (recorded, resolved) NOTIFYs
 * `CLASH_CHANNEL` with the page id, in the transaction that makes it, so it is heard at commit and
 * never for one that rolled back. The collab service re-reads the page's open clashes and sends
 * them to every client, whichever process or screen made the change.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import type { Node } from "@tiptap/pm/model";
import * as Y from "yjs";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { yDocToMarkdown, YDOC_FRAGMENT } from "@/lib/doc/codec";
import { withPageLock, type DocState } from "@/lib/doc/log";
import { clashes, docState } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { pageAccess, type Actor } from "./access";
import { readLiveDoc, writeLiveDoc } from "./doc";
import { emit } from "./events";
import { blocksOf, markdownOf, normalise, sameBlocks, type Merged } from "./merge";

/** `clashes.ranges`: one passage, as markdown on each side, and where the live side sits. */
export interface ClashRanges {
  live: {
    /** Base64 `Y.encodeRelativePosition`s on the `default` fragment: the passage's start and end. */
    start: string;
    end: string;
    /** Its blocks [from, to) when the clash was recorded. */
    from: number;
    to: number;
    markdown: string;
  };
  incoming: { markdown: string };
  base: { markdown: string };
}

export interface OpenClash {
  id: string;
  baseVersion: number | null;
  incomingVersion: number;
  ranges: ClashRanges;
  createdAt: Date;
}

/** The page's open clashes, oldest first. The caller has decided the reader may see the page. */
export async function openClashes(dbx: DbOrTx, pageId: string): Promise<OpenClash[]> {
  const rows = await dbx
    .select({ id: clashes.id, baseVersion: clashes.baseVersion, incomingVersion: clashes.incomingVersion, ranges: clashes.ranges, createdAt: clashes.createdAt })
    .from(clashes)
    .where(and(eq(clashes.pageId, pageId), eq(clashes.status, "open")))
    .orderBy(asc(clashes.createdAt), asc(clashes.id));
  return rows.map((r) => ({ ...r, ranges: r.ranges as ClashRanges }));
}

/** A top-level Yjs element the codec writes nothing for: a paragraph with no text in it. */
function isEmptyParagraph(el: unknown): boolean {
  return el instanceof Y.XmlElement && el.nodeName === "paragraph" && el.toArray().every((c) => c instanceof Y.XmlText && c.length === 0);
}

/**
 * Where each block is in the fragment: the fragment index of its k-th block, empty paragraphs
 * skipped, and one past the end for k = the block count. Null when the codec's reading of the doc
 * (`blocks` of them) does not line up with the fragment block for block.
 */
function blockSlots(fragment: Y.XmlFragment, blocks: number): number[] | null {
  const slots: number[] = [];
  fragment.toArray().forEach((el, i) => {
    if (!isEmptyParagraph(el)) slots.push(i);
  });
  if (slots.length !== blocks) return null;
  slots.push(fragment.length);
  return slots;
}

/** The block index a fragment index falls at: how many blocks come before it. */
function blockIndexAt(fragment: Y.XmlFragment, index: number): number {
  return fragment.toArray().slice(0, index).filter((el) => !isEmptyParagraph(el)).length;
}

/** The NOTIFY channel for a change to a page's open clashes; the payload is the page id. */
export const CLASH_CHANNEL = "library_clash";

async function notifyClashes(tx: Tx, pageId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${CLASH_CHANNEL}, ${pageId})`);
}

const encode = (rpos: Y.RelativePosition) => Buffer.from(Y.encodeRelativePosition(rpos)).toString("base64");

/**
 * Records a merge's clashes against `doc`, which already holds the merged text. Should the codec not
 * read the merged doc back block for block (a placeholder-codec edge, such as two lists made
 * neighbours), the whole doc is held as one passage rather than anchoring anything to the wrong
 * blocks.
 */
export async function recordClashes(
  tx: Tx,
  at: { organisationId: string; pageId: string; baseVersion: number | null; incomingVersion: number },
  doc: Y.Doc,
  merged: Merged,
  texts: { base: string; incoming: string },
): Promise<string[]> {
  if (merged.clashes.length === 0) return [];
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  const slots = blockSlots(fragment, merged.blocks.length);
  // In the fragment: each passage's first block, and the end of its last (an empty passage is the
  // point before block `from`).
  const passages = slots
    ? merged.clashes.map((p) => ({ ...p, start: slots[p.from]!, end: p.to > p.from ? slots[p.to - 1]! + 1 : slots[p.from]! }))
    : [{ from: 0, to: blocksOf(yDocToMarkdown(doc)).length, start: 0, end: fragment.length, base: normalise(texts.base), live: yDocToMarkdown(doc), incoming: normalise(texts.incoming) }];
  const ids: string[] = [];
  for (const p of passages) {
    const ranges: ClashRanges = {
      live: {
        start: encode(Y.createRelativePositionFromTypeIndex(fragment, p.start, 0)),
        end: encode(Y.createRelativePositionFromTypeIndex(fragment, p.end, -1)),
        from: p.from,
        to: p.to,
        markdown: p.live,
      },
      incoming: { markdown: p.incoming },
      base: { markdown: p.base },
    };
    const id = newId("clh");
    await tx.insert(clashes).values({ id, organisationId: at.organisationId, pageId: at.pageId, baseVersion: at.baseVersion, incomingVersion: at.incomingVersion, ranges });
    ids.push(id);
  }
  await emit(tx, "library.clash.opened", { organisationId: at.organisationId, pageId: at.pageId, incomingVersion: at.incomingVersion, clashIds: ids });
  await notifyClashes(tx, at.pageId);
  return ids;
}

/** The live doc's blocks, and where a passage sits in them now; null when either cannot be read. */
function locate(doc: Y.Doc, ranges: ClashRanges): { blocks: Node[]; from: number; to: number } | null {
  const fragment = doc.getXmlFragment(YDOC_FRAGMENT);
  const blocks = blocksOf(yDocToMarkdown(doc));
  if (!blockSlots(fragment, blocks.length)) return null;
  const at = (b64: string) => Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(Buffer.from(b64, "base64")), doc);
  const start = at(ranges.live.start);
  const end = at(ranges.live.end);
  if (!start || !end || start.type !== fragment || end.type !== fragment) return null;
  const from = blockIndexAt(fragment, start.index);
  return { blocks, from, to: Math.max(blockIndexAt(fragment, end.index), from) };
}

type Resolution = "live" | "incoming" | "edited";

/** Marks one clash resolved; the last one returns the page to live. Returns how many stay open. */
async function markResolved(tx: Tx, state: DocState, clashId: string, by: string, resolution: Resolution): Promise<number> {
  await tx.update(clashes).set({ status: "resolved", resolvedBy: by, resolvedAt: sql`now()`, resolution }).where(eq(clashes.id, clashId));
  const remaining = (await openClashes(tx, state.pageId)).length;
  if (remaining === 0) await tx.update(docState).set({ state: "live", updatedAt: sql`now()` }).where(eq(docState.pageId, state.pageId));
  await notifyClashes(tx, state.pageId);
  return remaining;
}

export type ResolveChoice = "live" | "incoming" | { markdown: string };

export type ResolveResult =
  | { ok: true; resolution: Resolution; remaining: number }
  | { ok: false; reason: "not-found"; message: string }
  | { ok: false; reason: "forbidden"; message: string }
  | { ok: false; reason: "no-open-clash"; message: string }
  | { ok: false; reason: "edit-instead"; message: string };

const NOT_FOUND = { ok: false, reason: "not-found", message: "There is no clash with that id on a page you can open." } as const;

/** Resolves one clash (needs `edit` in the page's space). */
export async function resolveClash(
  input: { actor: Actor; organisationId: string; clashId: string; choice: ResolveChoice },
  db: Db = getDb(),
): Promise<ResolveResult> {
  const [row] = await db.select({ pageId: clashes.pageId }).from(clashes).where(and(eq(clashes.id, input.clashId), eq(clashes.organisationId, input.organisationId)));
  if (!row || !(await pageAccess(db, { ...input, pageId: row.pageId }))) return NOT_FOUND;

  return withPageLock(db, row.pageId, async (tx, state): Promise<ResolveResult> => {
    const access = await pageAccess(tx, { ...input, pageId: row.pageId }, { lock: true });
    if (!access) return NOT_FOUND;
    if (access.right === "read") return { ok: false, reason: "forbidden", message: "You can read this page but not edit it, so you cannot resolve its clashes." };
    const clash = (await openClashes(tx, row.pageId)).find((c) => c.id === input.clashId);
    if (state.state !== "clash" || !clash) return { ok: false, reason: "no-open-clash", message: "That clash is already resolved: the page has moved on." };

    const resolution: Resolution = input.choice === "live" ? "live" : input.choice === "incoming" ? "incoming" : "edited";
    if (input.choice !== "live") {
      const doc = await readLiveDoc(tx, row.pageId);
      const at = locate(doc, clash.ranges);
      if (!at) return { ok: false, reason: "edit-instead", message: "This passage can no longer be found block for block. Edit it in the page, then keep the live side." };
      const chosen = blocksOf(input.choice === "incoming" ? clash.ranges.incoming.markdown : input.choice.markdown);
      const next = [...at.blocks.slice(0, at.from), ...chosen, ...at.blocks.slice(at.to)];
      await writeLiveDoc(tx, { organisationId: state.organisationId, pageId: row.pageId, authorId: input.actor.id }, doc, markdownOf(next));
    }
    return { ok: true, resolution, remaining: await markResolved(tx, state, clash.id, input.actor.id, resolution) };
  });
}

/**
 * After an edit appended in clash (§6.6: "Appended; may resolve a clash"): every open clash whose
 * passage now reads exactly as its incoming side is resolved, as edited, by the edit's author.
 */
export async function resolveAgreedClashes(tx: Tx, state: DocState, authorId: string): Promise<string[]> {
  const open = await openClashes(tx, state.pageId);
  if (open.length === 0) return [];
  const doc = await readLiveDoc(tx, state.pageId);
  const resolved: string[] = [];
  for (const clash of open) {
    const at = locate(doc, clash.ranges);
    if (!at || !sameBlocks(at.blocks.slice(at.from, at.to), blocksOf(clash.ranges.incoming.markdown))) continue;
    await markResolved(tx, state, clash.id, authorId, "edited");
    resolved.push(clash.id);
  }
  return resolved;
}
