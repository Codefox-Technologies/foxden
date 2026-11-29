/**
 * Purge of a doc's text (design §5.3, §6.6's "Purge" row, §16.4): how something that must not exist
 * (a leaked credential, a legal deletion request) is removed from every copy Library holds of it.
 * Only an active admin purges, with a reason, recorded in `audit`, and in every state of the page.
 *
 * The text is taken as given and, when it holds markdown's backslash escapes (copied from a version's
 * markdown), as it reads with them read: both spellings go. In one transaction under the page lock:
 * - each chosen version has every occurrence replaced by `PURGED`, inside
 *   `SET LOCAL library.purge = 'on'` (the versions trigger refuses a content change otherwise), and
 *   its credential flag is recomputed from what is left. A version is matched on its markdown and on
 *   what it reads as: the codec escapes markdown's punctuation (`_`, `*`, `[`...), so a value a person
 *   sees as `pass_word*1` is stored as `pass\_word\*1`, and a version holding it that way is rewritten
 *   through the live doc's own replacement (below) and written out again;
 * - the brain's remembered text of a call page (`brain_call_pages.filed_markdown`, 0100) and of a briefing
 *   (`brain_filed_texts`) is a copy of the page's own text, and is rewritten the same way, whichever versions were
 *   chosen;
 * - the live doc has the text replaced, wherever it is (in text, a mark's attributes or a block's),
 *   and its whole log is rewritten as one snapshot encoded with Yjs garbage collection on, so the
 *   text is in no row of `doc_updates` or `doc_state`; the epoch moves on and the collab service is
 *   told, so every client discards its copy and reloads (`rewriteLog`);
 * - clash rows holding the text are dropped, and a page left with no open clash is live again;
 * - the seams are called: for proposals, comments and previews, the index, the inbox entries and notice
 *   mails waiting to go that quote it (`purgeNotices`), and the shares and room items pinned to a purged
 *   version (`withdrawPurged`, which withdraws them).
 *
 * If a chosen version or the live doc still holds the text afterwards, nothing is purged and the
 * answer says so (`not-removed`).
 *
 * What it cannot reach, the dialog says: exports already downloaded, folders already synced, notice
 * emails already sent, backups until they age out, and the database's dead row versions and WAL until
 * vacuum and checkpoint.
 * Nothing here records the text itself: the audit row says which versions, never what.
 */
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { findCredentials } from "@codefox/shared/files/credentials.ts";
import * as Y from "yjs";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { markdownToDoc, markdownToYDoc, yDocToMarkdown, YDOC_FRAGMENT } from "@/lib/doc/codec";
import { rewriteLog, withPageLock, type DocState } from "@/lib/doc/log";
import { audit, brainCallPages, brainFiledTexts, clashes, docState, pageProposals, pages, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { readLiveDoc } from "./doc";
import { withdrawPurged } from "./pins";
import { purgeComments, purgeIndex, purgeNotices, purgePreviews, purgeProposals, type PurgeTarget } from "./seams";

/** What stands where purged text was. */
export const PURGED = "[removed]";

export interface PurgeInput {
  actorId: string;
  organisationId: string;
  pageId: string;
  /** The exact text to remove. */
  text: string;
  /** Which versions to rewrite: the admin's choice, typically the one that holds it and every later one that still does. */
  versions: number[];
  reason: string;
}

export type PurgeResult =
  | { ok: true; versions: number[]; clashesDropped: number; epoch: number | null }
  | { ok: false; reason: "forbidden" | "not-found" | "no-reason" | "no-text" | "not-removed" };

/** Thrown to roll a purge back when a copy still holds the text after it. */
class NotRemoved extends Error {}

/** The spellings of `text` to remove: as given, and with markdown's backslash escapes read. */
function spellings(text: string): string[] {
  const read = text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return read && read !== text ? [text, read] : [text];
}

export async function purgeDocText(input: PurgeInput, db: Db = getDb()): Promise<PurgeResult> {
  if (!input.reason.trim()) return { ok: false, reason: "no-reason" };
  if (!input.text) return { ok: false, reason: "no-text" };
  const [admin] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, input.actorId), eq(users.organisationId, input.organisationId), eq(users.role, "admin"), eq(users.kind, "person"), sql`${users.deactivatedAt} IS NULL`));
  if (!admin) return { ok: false, reason: "forbidden" };
  // Not a space right: an admin purges in any space of their organisation.
  const [page] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, input.pageId), eq(pages.organisationId, input.organisationId)));
  if (!page) return { ok: false, reason: "not-found" };

  try {
    return await withPageLock(db, input.pageId, (tx, state) => purgeLocked(tx, state, input));
  } catch (e) {
    if (e instanceof NotRemoved) return { ok: false, reason: "not-removed" };
    throw e;
  }
}

/** Why a purge happened that no person asked for: the source of the text took it away (B2, the brain's listener). */
export const SYSTEM_PURGE_REASONS = ["source-redacted", "source-deleted"] as const;
export type SystemPurgeReason = (typeof SYSTEM_PURGE_REASONS)[number];

/**
 * A purge no person asked for (B1, for B2): text another product told Library to forget, a line its owner redacted
 * in Arctic, or a call deleted there, removed from every version, proposal, comment and index entry exactly as an
 * admin's purge removes it. The actor is the identity that filed the text (the brain's agent), the reason one of
 * {@link SYSTEM_PURGE_REASONS}, and the audit row says so; it never records the text.
 */
export async function purgeAsSystem(input: Omit<PurgeInput, "reason"> & { reason: SystemPurgeReason }, db: Db = getDb()): Promise<PurgeResult> {
  if (!SYSTEM_PURGE_REASONS.includes(input.reason)) return { ok: false, reason: "no-reason" };
  if (!input.text) return { ok: false, reason: "no-text" };
  const [page] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, input.pageId), eq(pages.organisationId, input.organisationId)));
  if (!page) return { ok: false, reason: "not-found" };
  try {
    return await withPageLock(db, input.pageId, (tx, state) => purgeLocked(tx, state, input));
  } catch (e) {
    if (e instanceof NotRemoved) return { ok: false, reason: "not-removed" };
    throw e;
  }
}

async function purgeLocked(tx: Tx, state: DocState, input: PurgeInput): Promise<PurgeResult> {
  const forms = spellings(input.text);
  await tx.execute(sql`SET LOCAL library.purge = 'on'`);
  const target: PurgeTarget = { organisationId: input.organisationId, pageId: input.pageId, text: input.text, spellings: forms, replacement: PURGED };

  const purged: number[] = [];
  const chosen = input.versions.length
    ? await tx
        .select({ id: versions.id, number: versions.number, markdown: versions.markdown })
        .from(versions)
        .where(and(eq(versions.pageId, input.pageId), inArray(versions.number, input.versions)))
    : [];
  for (const v of chosen) {
    if (v.markdown === null) continue;
    const markdown = purgeMarkdown(v.markdown, forms);
    if (forms.some((f) => markdownHolds(markdown, f))) throw new NotRemoved();
    if (markdown === v.markdown) continue;
    await tx.update(versions).set({ markdown, credentialFlagged: findCredentials(markdown).length > 0 }).where(eq(versions.id, v.id));
    purged.push(v.number);
  }

  // What the brain remembers it last filed on this page (0100): a call's, found by the page or by the proposed page it
  // came of, and a briefing's.
  const remembered = await tx
    .select({ meetingId: brainCallPages.meetingId, spaceId: brainCallPages.spaceId, markdown: brainCallPages.filedMarkdown })
    .from(brainCallPages)
    .where(
      and(
        eq(brainCallPages.organisationId, input.organisationId),
        isNotNull(brainCallPages.filedMarkdown),
        or(eq(brainCallPages.pageId, input.pageId), inArray(brainCallPages.pageProposalId, tx.select({ id: pageProposals.id }).from(pageProposals).where(eq(pageProposals.pageId, input.pageId)))),
      ),
    );
  for (const r of remembered) {
    const markdown = purgeMarkdown(r.markdown!, forms);
    if (forms.some((f) => markdownHolds(markdown, f))) throw new NotRemoved();
    if (markdown === r.markdown) continue;
    await tx
      .update(brainCallPages)
      .set({ filedMarkdown: markdown })
      .where(and(eq(brainCallPages.organisationId, input.organisationId), eq(brainCallPages.meetingId, r.meetingId), eq(brainCallPages.spaceId, r.spaceId)));
  }

  const [kept] = await tx.select({ markdown: brainFiledTexts.filedMarkdown }).from(brainFiledTexts).where(eq(brainFiledTexts.pageId, input.pageId));
  if (kept) {
    const markdown = purgeMarkdown(kept.markdown, forms);
    if (forms.some((f) => markdownHolds(markdown, f))) throw new NotRemoved();
    if (markdown !== kept.markdown) await tx.update(brainFiledTexts).set({ filedMarkdown: markdown }).where(eq(brainFiledTexts.pageId, input.pageId));
  }

  // The log, in every state: text typed and deleted in the session is in it too.
  const epoch = state.lastSeq > 0 ? (await rewriteLog(tx, input.pageId, await purgedSnapshot(tx, input.pageId, forms))).epoch : null;

  let clashesDropped = 0;
  for (const f of forms) clashesDropped += await dropClashesHolding(tx, input.pageId, f);
  if (state.state === "clash") {
    const [open] = await tx.select({ n: sql<number>`count(*)::int` }).from(clashes).where(and(eq(clashes.pageId, input.pageId), eq(clashes.status, "open")));
    if (open!.n === 0) await tx.update(docState).set({ state: "live", updatedAt: sql`now()` }).where(eq(docState.pageId, input.pageId));
  }

  await purgeProposals(tx, target);
  await purgeComments(tx, target);
  await purgePreviews(tx, target);
  await purgeIndex(tx, target);
  await purgeNotices(tx, target);
  await withdrawPurged(tx, { organisationId: input.organisationId, pageId: input.pageId, versions: purged, images: [] });

  await tx.insert(audit).values({
    id: newId("aud"),
    organisationId: input.organisationId,
    actorId: input.actorId,
    action: "purge",
    subjectKind: "page",
    subjectId: input.pageId,
    reason: input.reason.trim(),
    detail: { versions: purged, clashesDropped, logRewritten: epoch !== null, epoch },
  });
  return { ok: true, versions: purged, clashesDropped, epoch };
}

/** The live doc with the text replaced everywhere, encoded with garbage collection on. Refuses to return bytes that still hold it. */
async function purgedSnapshot(tx: Tx, pageId: string, forms: string[]): Promise<Uint8Array> {
  const doc = await readLiveDoc(tx, pageId); // gc on
  for (const f of forms) purgeFromYDoc(doc, f);
  const snapshot = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  if (forms.some((f) => masked(Buffer.from(snapshot).toString("latin1")).includes(Buffer.from(f).toString("latin1")))) throw new NotRemoved();
  return snapshot;
}

/** `s` with each `PURGED` blanked out, so a text that is part of the marker is not found in it. */
const masked = (s: string) => s.replaceAll(PURGED, "\u0000");

/**
 * A version's markdown with every spelling replaced: as written, then (if it still reads as holding
 * one) through a Yjs doc of it, as the live doc is purged, and written out again.
 */
function purgeMarkdown(md: string, forms: string[]): string {
  const replaced = forms.reduce((m, f) => m.replaceAll(f, PURGED), md);
  if (!forms.some((f) => markdownHolds(replaced, f))) return replaced;
  const doc = markdownToYDoc(replaced);
  for (const f of forms) purgeFromYDoc(doc, f);
  const out = yDocToMarkdown(doc);
  doc.destroy();
  return out;
}

/** Markdown with `text` replaced by `PURGED`, in each spelling a purge takes: for a copy of a page's text kept outside its versions. */
export function purgeText(md: string, text: string): string {
  return purgeMarkdown(md, spellings(text));
}

/** Whether markdown holds the text as written, or reads as holding it: in a block's text, or an attribute of a block or a mark. */
export function markdownHolds(md: string, text: string): boolean {
  if (masked(md).includes(text)) return true;
  let found = false;
  markdownToDoc(md).descendants((node) => {
    if (found) return false;
    found = (node.isTextblock && masked(node.textContent).includes(text)) || holds(node.attrs, text) || node.marks.some((m) => holds(m.attrs, text));
    return !found;
  });
  return found;
}

/** Replaces `text` everywhere in a live doc, in one Yjs transaction: text, marks' attributes, blocks' attributes. */
export function purgeFromYDoc(doc: Y.Doc, text: string): void {
  doc.transact(() => replaceIn(doc.getXmlFragment(YDOC_FRAGMENT), text));
}

/** Every string inside `value` (an attribute: a string, or a mark's attributes object) with the text replaced. */
function scrub(value: unknown, text: string): unknown {
  if (typeof value === "string") return value.replaceAll(text, PURGED);
  if (Array.isArray(value)) return value.map((v) => scrub(v, text));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, text)]));
  return value;
}

const holds = (value: unknown, text: string) => JSON.stringify(value ?? null).includes(JSON.stringify(text).slice(1, -1));

function replaceIn(type: Y.XmlFragment | Y.XmlElement, text: string): void {
  for (const child of type.toArray()) {
    if (child instanceof Y.XmlText) {
      replaceInText(child, text);
    } else if (child instanceof Y.XmlElement) {
      for (const [key, value] of Object.entries(child.getAttributes())) if (holds(value, text)) child.setAttribute(key, scrub(value, text) as string);
      // A block's source markdown (extensions.ts) may spell the text with escapes its text has not:
      // it goes, and the block is written the canonical way from what it now holds.
      const source = child.getAttribute("md");
      if (typeof source === "string" && markdownHolds(source, text)) {
        child.removeAttribute("md");
        child.removeAttribute("lazy");
      }
      replaceIn(child, text);
    }
  }
}

/** A text node: the text's occurrences, and any mark attributes (a link's href) that hold it. */
function replaceInText(node: Y.XmlText, text: string): void {
  type Op = { insert: unknown; attributes?: Record<string, unknown> };
  // A run whose marks hold the text is rewritten whole (re-formatting would leave the old mark's item
  // beside the new one), keeping its length so the offsets after it stand.
  let at = 0;
  for (const op of node.toDelta() as Op[]) {
    const length = typeof op.insert === "string" ? op.insert.length : 1;
    if (op.attributes && holds(op.attributes, text)) {
      const attributes = scrub(op.attributes, text) as Record<string, unknown>;
      node.delete(at, length);
      if (typeof op.insert === "string") node.insert(at, op.insert, attributes);
      else node.insertEmbed(at, scrub(op.insert, text) as object, attributes);
    }
    at += length;
  }
  // An embed counts as one position; U+FFFC stands in for it so offsets match the node's.
  const plain = () => (node.toDelta() as Op[]).map((op) => (typeof op.insert === "string" ? op.insert : "￼")).join("");
  for (let from = plain().indexOf(text); from !== -1; from = plain().indexOf(text, from + PURGED.length)) {
    let format: Record<string, unknown> | undefined;
    let pos = 0;
    for (const op of node.toDelta() as Op[]) {
      const length = typeof op.insert === "string" ? op.insert.length : 1;
      if (from < pos + length) {
        format = op.attributes;
        break;
      }
      pos += length;
    }
    node.delete(from, text.length);
    node.insert(from, PURGED, format);
  }
}

async function dropClashesHolding(tx: Tx, pageId: string, text: string): Promise<number> {
  const rows = await tx.select({ id: clashes.id, ranges: clashes.ranges }).from(clashes).where(eq(clashes.pageId, pageId));
  const doomed = rows.filter((r) => holds(r.ranges, text)).map((r) => r.id);
  if (doomed.length) await tx.delete(clashes).where(inArray(clashes.id, doomed));
  return doomed.length;
}
