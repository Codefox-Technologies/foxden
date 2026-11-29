/**
 * Accepting and turning down what waits, from Waiting for you (H10). Each is the
 * function its own screen already calls, with the same rights decided again, the same refusals and the same audit;
 * nothing here writes a page, a proposal or a thread itself.
 *
 * | What | Accept | Turn down |
 * |---|---|---|
 * | A suggestion | `decideChanges` with every waiting change, by the hash the list showed (the review's Accept all) | `decideChanges` `all: "reject"` (the review's Turn down all) |
 * | A proposed page | `acceptPageProposal` (its review's Accept page) | `declinePageProposal` (its Decline) |
 * | The gardener's mark | `renditionIssue` then `setRendition` (`how: "screen"`), then `setResolved` on its thread | `setResolved` |
 * | The gardener's merge | never from the list: a merge is `merge_pages`, an AI's tool (below) | `setResolved` |
 *
 * A suggestion that conflicts with the page's edits since, or was revised since the list was drawn, is refused as its
 * review refuses it, and the answer points at the review, where a conflict is decided change by change. Never in one
 * step, whatever the list sent (lib/waiting/read.ts `oneStep`), and so sent to its review: a suggestion or a proposed
 * page that holds what looks like a credential (the review warns before anything is accepted), and a suggestion whose
 * page has moved on since it was made (the review shows both versions and any conflict first). A mark never re-points
 * a file already marked as another doc's: it is refused, naming that doc. A mark is a
 * person's own act, so the rule is the edit right on both pages in one space (lib/pages/renditions.ts' header), not
 * the AI's rule `mark_rendition` adds (where AI changes land). Resolving a thread is what keeps the pair from being
 * suggested again: the gardener reads its key from the comment, whatever became of the thread.
 *
 * A merge is not performed here: `mergePages` (lib/write/merge-pages.ts) is an AI's merge, inside an AI session and only
 * where AI edits save at once, and Library has no merge a person makes on screen. Accepting one is the person asking
 * their agent to call `merge_pages` with the two pages the list names; once merged, the page goes to the trash and its
 * thread leaves the list.
 */
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { setResolved } from "@/lib/comments/write";
import { getPage } from "@/lib/pages/queries";
import { isFolderPage, renditionIssue, setRendition } from "@/lib/pages/renditions";
import { decideChanges } from "@/lib/proposals/accept";
import { acceptPageProposal, declinePageProposal, pageProposalPath } from "@/lib/proposals/new-page";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { gardenerComment, pairOf } from "./garden";
import { otherEnd, WAITING_KINDS, type WaitingKind } from "./read";

/** What the list sends for one item: its kind and id, and for a suggestion the changes (number and hash) it showed. */
export interface WaitingRef {
  kind: WaitingKind;
  id: string;
  changes?: Array<{ number: number; hash: string }>;
}

export type Decided = { kind: WaitingKind; id: string; ok: true; words: string; href?: string };
export type Refused = { kind: WaitingKind; id: string; ok: false; reason: string; words: string; href?: string };

/** The most items one bulk accept or turn-down acts on. */
export const DECIDE_MAX = 50;

const done = (ref: WaitingRef, words: string, href?: string): Decided => ({ kind: ref.kind, id: ref.id, ok: true, words, ...(href ? { href } : {}) });
const refused = (ref: WaitingRef, reason: string, words: string, href?: string): Refused => ({ kind: ref.kind, id: ref.id, ok: false, reason, words, ...(href ? { href } : {}) });

/** The answers for an id the person cannot open, word for word as `decideChanges` and `acceptPageProposal` give them. */
const NO_SUGGESTION = "There is no suggestion with that id that you can open.";
const NO_PAGE_PROPOSAL = "There is no suggested page with that id that you can open.";

const FLAGGED_WORDS = "It holds what looks like a password or a key. Open its review, which shows where, before you accept it.";

const MERGE_WORDS =
  "A merge is made by your agent: ask it to call merge_pages with this page and the other one, in a space where AI edits save at once. Once merged, this leaves the list.";

/** The gardener's open pair thread, on a page the person reads: its page, space and comment. Null otherwise. */
async function pairThread(db: Db, viewer: Viewer, threadId: string) {
  const [row] = (await db.execute(sql`
    SELECT t.id, t.page_id, t.resolved_at, k.idempotency_key AS key, k.body
      FROM comment_threads t JOIN comments k ON k.thread_id = t.id
     WHERE t.organisation_id = ${viewer.organisationId} AND t.id = ${threadId} AND k.deleted_at IS NULL AND ${gardenerComment("k")}
     LIMIT 1`)) as unknown as Array<{ id: string; page_id: string; resolved_at: Date | null; key: string; body: string }>;
  if (!row) return null;
  const page = await getPage(db, viewer, row.page_id);
  if (!page || page.trashedAt) return null;
  return { ...row, what: pairOf(row.key)!, page };
}

async function resolve(db: Db, viewer: Viewer, ref: WaitingRef, words: string): Promise<Decided | Refused> {
  const r = await setResolved({ actor: { id: viewer.id, kind: "person" }, organisationId: viewer.organisationId, threadId: ref.id, resolved: true }, db);
  return r.ok ? done(ref, words) : refused(ref, r.reason, r.message);
}

/** Accepts one item as its own screen would; a refusal says why, and where to go instead. */
export async function acceptWaiting(viewer: Viewer, ref: WaitingRef, db: Db = getDb()): Promise<Decided | Refused> {
  const actor = { id: viewer.id, kind: "person" as const };
  if (ref.kind === "suggestion") {
    const changes = ref.changes ?? [];
    if (!changes.length) return refused(ref, "invalid", "Open its review to see its changes, then decide.");
    const [p] = (await db.execute(sql`
      SELECT p.page_id, p.credential_flagged, p.base_version, (SELECT max(v.number) FROM versions v WHERE v.page_id = p.page_id) AS current_version
        FROM proposals p WHERE p.organisation_id = ${viewer.organisationId} AND p.id = ${ref.id}`)) as unknown as Array<{ page_id: string; credential_flagged: boolean; base_version: number; current_version: number | null }>;
    // Nothing about it is said to someone who cannot open its review (its page, as the review screen reads it): the
    // same not-found as for an id that does not exist.
    const page = p ? await getPage(db, viewer, p.page_id) : null;
    if (!p || !page || page.trashedAt || page.kind !== "doc") return refused(ref, "not-found", NO_SUGGESTION);
    const review = `/p/${p.page_id}/proposals/${ref.id}`;
    if (p.credential_flagged) return refused(ref, "review", FLAGGED_WORDS, review);
    if (p.current_version !== null && Number(p.current_version) !== Number(p.base_version)) {
      return refused(ref, "review", `The page has moved on since this suggestion was made (version ${p.base_version}, now ${p.current_version}). Open its review to see what changed first.`, review);
    }
    const r = await decideChanges({ actor, organisationId: viewer.organisationId, proposalId: ref.id, decisions: changes.map((c) => ({ number: c.number, hash: c.hash, decision: "accept" as const })) }, db);
    if (r.ok) return done(ref, r.version !== null && !r.replayed ? `Accepted into version ${r.version}.` : "Accepted.");
    // Its review decides a conflict change by change, and shows a revised change again.
    return refused(ref, r.reason, r.message, r.reason === "conflict" || r.reason === "revised" ? await reviewHref(db, viewer, ref.id) : undefined);
  }
  if (ref.kind === "page") {
    const [pp] = (await db.execute(sql`
      SELECT pp.credential_flagged, pp.space_id FROM page_proposals pp
       WHERE pp.organisation_id = ${viewer.organisationId} AND pp.id = ${ref.id}`)) as unknown as Array<{ credential_flagged: boolean; space_id: string }>;
    // As its review screen reads it: through its space, which someone who cannot open it is told nothing about.
    const space = pp ? await getSpace(db, viewer, { id: pp.space_id }) : null;
    if (!pp || !space) return refused(ref, "not-found", NO_PAGE_PROPOSAL);
    if (pp.credential_flagged) return refused(ref, "review", FLAGGED_WORDS, pageProposalPath(space.slug, ref.id));
    const r = await acceptPageProposal({ viewer, proposalId: ref.id }, db);
    if (!r.ok) return refused(ref, r.reason, r.message);
    const also = [r.keyLeftOff ? `Another page has the key "${r.keyLeftOff}" now, so this one has none.` : null, r.parentGone ? "The page it was to go under is gone, so it is at the top of the space." : null].filter(Boolean);
    return done(ref, ["Accepted: the page is in the space.", ...also].join(" "), r.pageId ? `/p/${r.pageId}` : undefined);
  }
  const pair = await pairThread(db, viewer, ref.id);
  if (!pair || pair.resolved_at) return refused(ref, "not-found", "That suggestion is no longer open, or you cannot open its page.");
  if (pair.what === "merge") return refused(ref, "merge", MERGE_WORDS, `/p/${pair.page.id}#thread-${pair.id}`);
  const other = await otherEnd(db, { what: "rendition", key: pair.key, body: pair.body, pageId: pair.page.id, spaceId: pair.page.spaceId });
  const doc = other ? await getPage(db, viewer, other.id) : null;
  if (!doc) return refused(ref, "not-found", "The doc the gardener named is gone or renamed, so this cannot be marked from here. Turn the suggestion down, or mark it on its page with your agent.");
  if (!canEditPages(pair.page.space)) return refused(ref, "forbidden", `You can read ${pair.page.space.name} but not change its pages. A manager of it can give you the edit right.`);
  const issue = renditionIssue(pair.page, doc, doc.kind === "doc" && (await isFolderPage(db, doc.id)), doc.space.name);
  if (issue) return refused(ref, issue.code, issue.message);
  // Only an unmarked file (or one marked so already): a mark made since, by anyone, is never re-pointed from here.
  const set = await db.transaction((tx) => setRendition(tx, { organisationId: viewer.organisationId, actorId: viewer.id, pageId: pair.page.id, to: doc.id, session: null, how: "screen", expect: null }));
  if (!set.changed && set.before !== doc.id) {
    const marked = set.before ? await getPage(db, viewer, set.before) : null;
    return refused(ref, "already-marked", `${pair.page.title} is already marked as another format of ${marked ? marked.title : "another doc"}. Change that on its page if it is wrong.`, marked ? `/p/${marked.id}` : undefined);
  }
  return resolve(db, viewer, ref, `${pair.page.title} is marked as another format of ${doc.title}.`);
}

/** Turns one item down as its own screen would: the suggestion or the page declined, the gardener's thread resolved. */
export async function rejectWaiting(viewer: Viewer, ref: WaitingRef, db: Db = getDb()): Promise<Decided | Refused> {
  const actor = { id: viewer.id, kind: "person" as const };
  if (ref.kind === "suggestion") {
    const r = await decideChanges({ actor, organisationId: viewer.organisationId, proposalId: ref.id, all: "reject" }, db);
    return r.ok ? done(ref, "Suggestion turned down.") : refused(ref, r.reason, r.message);
  }
  if (ref.kind === "page") {
    const r = await declinePageProposal({ viewer, proposalId: ref.id }, db);
    return r.ok ? done(ref, "Declined: nothing was added to the space.") : refused(ref, r.reason, r.message);
  }
  const pair = await pairThread(db, viewer, ref.id);
  if (!pair || pair.resolved_at) return refused(ref, "not-found", "That suggestion is no longer open, or you cannot open its page.");
  return resolve(db, viewer, ref, "Turned down: the gardener will not suggest it again.");
}

async function reviewHref(db: Db, viewer: Viewer, proposalId: string): Promise<string | undefined> {
  const [row] = (await db.execute(sql`SELECT page_id FROM proposals WHERE organisation_id = ${viewer.organisationId} AND id = ${proposalId}`)) as unknown as Array<{ page_id: string }>;
  return row ? `/p/${row.page_id}/proposals/${proposalId}` : undefined;
}

/** What a screen or a caller sent, checked: at most `DECIDE_MAX` items, each a kind and an id, a suggestion's changes whole numbers and hashes. */
export function refsOf(raw: unknown): WaitingRef[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > DECIDE_MAX) throw new Error(`Choose from 1 to ${DECIDE_MAX} things to decide.`);
  return raw.map((r: Record<string, unknown>) => {
    const kind = r?.kind;
    if (!(WAITING_KINDS as readonly unknown[]).includes(kind) || typeof r.id !== "string" || !r.id || r.id.length > 64) throw new Error("Choose something waiting for you.");
    const changes = r.changes === undefined ? undefined : r.changes;
    if (changes !== undefined && (!Array.isArray(changes) || changes.length > 1000 || !changes.every((c) => c && Number.isInteger(c.number) && c.number >= 1 && typeof c.hash === "string" && c.hash.length <= 128))) {
      throw new Error("Choose something waiting for you.");
    }
    return { kind: kind as WaitingKind, id: r.id, ...(changes ? { changes: (changes as Array<{ number: number; hash: string }>).map((c) => ({ number: c.number, hash: c.hash })) } : {}) };
  });
}
