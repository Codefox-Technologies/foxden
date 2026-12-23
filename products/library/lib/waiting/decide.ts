/**
 * Each is the function its own screen calls, deciding the same rights again; nothing here writes a page, a
 * proposal or a thread itself. Never accepted in one step, whatever the list sent: anything that holds
 * what looks like a credential, and a suggestion whose page has moved on (`oneStep`).
 */
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { getPage } from "@/lib/pages/queries";
import { decideChanges } from "@/lib/proposals/accept";
import { acceptPageProposal, declinePageProposal, pageProposalPath } from "@/lib/proposals/new-page";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { WAITING_KINDS, type WaitingKind } from "./read";

/** What the list sends for one item: its kind and id, and for a suggestion the changes (number and hash) it showed. */
export interface WaitingRef {
  kind: WaitingKind;
  id: string;
  changes?: Array<{ number: number; hash: string }>;
}

export type Decided = { kind: WaitingKind; id: string; ok: true; words: string; href?: string };
export type Refused = { kind: WaitingKind; id: string; ok: false; reason: string; words: string; href?: string };

export const DECIDE_MAX = 50;

const done = (ref: WaitingRef, words: string, href?: string): Decided => ({ kind: ref.kind, id: ref.id, ok: true, words, ...(href ? { href } : {}) });
const refused = (ref: WaitingRef, reason: string, words: string, href?: string): Refused => ({ kind: ref.kind, id: ref.id, ok: false, reason, words, ...(href ? { href } : {}) });

/** The answers for an id the person cannot open, word for word as `decideChanges` and `acceptPageProposal` give them. */
const NO_SUGGESTION = "There is no suggestion with that id that you can open.";
const NO_PAGE_PROPOSAL = "There is no suggested page with that id that you can open.";

const FLAGGED_WORDS = "It holds what looks like a password or a key. Open its review, which shows where, before you accept it.";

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

/** Turns one item down as its own screen would: the suggestion or the page declined. */
export async function rejectWaiting(viewer: Viewer, ref: WaitingRef, db: Db = getDb()): Promise<Decided | Refused> {
  const actor = { id: viewer.id, kind: "person" as const };
  if (ref.kind === "suggestion") {
    const r = await decideChanges({ actor, organisationId: viewer.organisationId, proposalId: ref.id, all: "reject" }, db);
    return r.ok ? done(ref, "Suggestion turned down.") : refused(ref, r.reason, r.message);
  }
  const r = await declinePageProposal({ viewer, proposalId: ref.id }, db);
  return r.ok ? done(ref, "Declined: nothing was added to the space.") : refused(ref, r.reason, r.message);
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
