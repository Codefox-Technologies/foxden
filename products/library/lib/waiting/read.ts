/**
 * What waits for a person to review (H10): across every space where they may
 * accept, the suggestions on its docs, the pages proposed in it, and the gardener's mark and merge suggestions
 * (./garden.ts), oldest first, with how many of each wait in each space.
 *
 * - **Where a person may accept** is where the screens already let them: a space they read in which they may edit
 *   pages (`listSpaces`, then `canEditPages`: the edit right, which only a space's membership gives, in a space that is
 *   not a mirror). That is the rule `decideChanges` (a suggestion), `acceptPageProposal` (a proposed page),
 *   `renditionIssue` with the edit right (a mark) and `setResolved` (a thread) each decide again when one is acted on.
 *   An admin is no reader of a space by being an admin, so a space they cannot read is never counted or named.
 * - **Never their own:** a suggestion or a page they proposed waits for someone else.
 * - **Never an agent:** an AI never accepts or turns down, so nothing waits for an agent identity.
 * - **Live only:** a suggestion with a change still waiting on a doc not in the trash; a proposed page still open; a
 *   gardener's thread still open, its comment not deleted, on a page not in the trash.
 * - **Bounded:** the counts are one grouped read per kind over the person's spaces; the items are at most `limit`
 *   (`WAITING_LIST_MAX` at most) per kind before they are put in order, and a suggestion's waiting changes are read for
 *   those listed only.
 * - **The gardener's own**: a mark or merge thread counts only when lib/waiting/garden.ts `gardenerComment` says its
 *   first comment is the gardener's, never by its key alone.
 * - **One step only where it is safe**: never a suggestion or a proposed page holding what looks like a credential (its
 *   review warns first), nor a suggestion whose page has moved on since it was made (its review shows the conflicts).
 * - **`asked`** (the summary, pushed rather than pulled): only what the space's `review_asks` would ask this person to
 *   review (`reviewersOf`, `pageProposalReviewersOf`), with the counts made from that.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PreviewOp } from "@/lib/db/schema";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { pageProposalReviewersOf, reviewersOf } from "@/lib/proposals/access";
import { pageProposalPath } from "@/lib/proposals/new-page";
import { canEditPages, listSpaces, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { GARDEN_PAIR_PATTERNS, gardenerComment, gardenPairKey, namedIn, pairOf, pairReason } from "./garden";

export const WAITING_KINDS = ["suggestion", "page", "mark", "merge"] as const;
export type WaitingKind = (typeof WAITING_KINDS)[number];

/** The most items one read lists; the counts still count every one. */
export const WAITING_LIST_MAX = 200;
const DAY_MS = 86_400_000;

export interface WaitingItem {
  kind: WaitingKind;
  /** The suggestion's, the proposed page's or the gardener's thread's id. */
  id: string;
  space: { id: string; slug: string; name: string };
  /** The page it is on: the doc a suggestion changes, the file to mark, the page to merge away; null for a proposed page. */
  page: { id: string; title: string } | null;
  /** What it is called: the page's title, or a proposed page's own. */
  title: string;
  /** The other page a mark or a merge names (the doc, the page to keep), when it can still be found; else null. */
  other: { id: string; title: string } | null;
  by: { id: string; name: string; kind: "person" | "agent" };
  fromAi: boolean;
  /** One line on why: its note, the change it makes, or the gardener's reason. Null when withheld. */
  reason: string | null;
  since: Date;
  /** Whole days it has waited, and whether that is past the organisation's `waitingOverdueDays`. */
  days: number;
  overdue: boolean;
  /** Its review: the suggestion's, the proposed page's, or the page's thread. */
  href: string;
  /** A suggestion's changes still waiting, by the hash a reviewer is shown: what accepting it from the list sends. */
  changes: Array<{ number: number; hash: string }>;
  /** It holds what looks like a credential: its review warns before anything is accepted. */
  credentialFlagged: boolean;
  /** A suggestion made on an older version than the page is at now: the version it was made on, and the page's now. */
  moved: { from: number; to: number } | null;
  /**
   * Whether the list can accept it in one step: never a merge (a person merges with merge_pages), nor a mark whose doc is
   * gone, nor anything flagged for a credential, nor a suggestion whose page has moved on since (each to its review).
   */
  oneStep: boolean;
}

export interface WaitingSpace {
  id: string;
  slug: string;
  name: string;
  counts: Record<WaitingKind, number>;
  total: number;
  oldest: Date;
}

export interface Waiting {
  /** Each space with anything waiting, the one waiting longest first. */
  spaces: WaitingSpace[];
  /** The items listed, oldest first (at most `limit`). */
  items: WaitingItem[];
  total: number;
  /** The organisation's days before an item is marked as waiting long. */
  overdueDays: number;
  /**
   * `asked` only: a kind had more waiting than one read lists (`WAITING_LIST_MAX`), so the counts made after filtering
   * by `review_asks` are a floor ("at least"), never the whole.
   */
  atLeast?: boolean;
}

const zero = (): Record<WaitingKind, number> => ({ suggestion: 0, page: 0, mark: 0, merge: 0 });
const EMPTY = (overdueDays: number): Waiting => ({ spaces: [], items: [], total: 0, overdueDays });

/** The spaces where this reader may accept: a person's, where they may edit pages. */
export async function acceptingSpaces(db: DbOrTx, reader: Viewer): Promise<SpaceView[]> {
  if ((reader.kind ?? "person") !== "person") return [];
  return (await listSpaces(db, reader)).filter(canEditPages);
}

/** A suggestion's first waiting change as one line: what it adds, removes or changes. */
export function previewLine(ops: readonly PreviewOp[] | null | undefined): string | null {
  if (!ops?.length) return null;
  const words = (op: PreviewOp["op"]) => ops.filter((o) => o.op === op).map((o) => o.text).join(" ").replace(/\s+/g, " ").trim();
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 119)}…` : s);
  const [added, removed] = [words("added"), words("removed")];
  if (added && removed) return `Changes “${cut(removed)}” to “${cut(added)}”`;
  if (added) return `Adds “${cut(added)}”`;
  if (removed) return `Removes “${cut(removed)}”`;
  return null;
}

const firstLine = (s: string | null) => s?.split("\n").map((l) => l.trim()).find(Boolean)?.slice(0, 240) ?? null;

type Row = Record<string, unknown>;
const rows = async (db: DbOrTx, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Row[];

/** SQL: the open suggestions in these spaces with a change still waiting, not the reader's. */
const suggestionsWhere = (org: string, me: string, ids: string[]) => sql`
  p.organisation_id = ${org} AND p.status = 'open' AND p.proposer_id <> ${me}
  AND pg.space_id = ANY(${sql.param(ids)}::text[]) AND pg.trashed_at IS NULL AND pg.kind = 'doc'
  AND EXISTS (SELECT 1 FROM proposal_changes c WHERE c.proposal_id = p.id AND c.decision IS NULL)`;

/** SQL: the proposed pages open in these spaces, not the reader's. */
const pagesWhere = (org: string, me: string, ids: string[]) => sql`
  pp.organisation_id = ${org} AND pp.status = 'open' AND pp.proposer_id <> ${me} AND pp.space_id = ANY(${sql.param(ids)}::text[])`;

/** SQL: the gardener's open mark and merge threads in these spaces: its first comment the gardener's (`gardenerComment`), not deleted. */
const pairsWhere = (org: string, ids: string[]) => sql`
  t.organisation_id = ${org} AND t.resolved_at IS NULL AND k.deleted_at IS NULL AND ${gardenerComment("k")}
  AND pg.space_id = ANY(${sql.param(ids)}::text[]) AND pg.trashed_at IS NULL`;

/**
 * What waits for this reader, in the spaces where they may accept (or the one `space` names, by slug or id), oldest
 * first. `limit` 0 reads the counts alone (a space's line, the summary's numbers).
 */
export async function waitingFor(db: DbOrTx, reader: Viewer, opts: { space?: string; kinds?: readonly WaitingKind[]; limit?: number; now?: Date; asked?: boolean } = {}): Promise<Waiting> {
  const org = await organisationDefaults(db, reader.organisationId);
  const overdueDays = org.waitingOverdueDays;
  const spaces = (await acceptingSpaces(db, reader)).filter((s) => !opts.space || s.slug === opts.space || s.id === opts.space);
  if (!spaces.length) return EMPTY(overdueDays);
  const ids = spaces.map((s) => s.id);
  const bySpace = new Map(spaces.map((s) => [s.id, s]));
  const kinds = new Set<WaitingKind>(opts.kinds?.length ? opts.kinds : WAITING_KINDS);
  const o = reader.organisationId;
  const me = reader.id;

  const counted = await rows(
    db,
    sql`
    SELECT 'suggestion' AS kind, pg.space_id, count(*)::int AS n, min(p.created_at) AS oldest
      FROM proposals p JOIN pages pg ON pg.organisation_id = p.organisation_id AND pg.id = p.page_id
     WHERE ${suggestionsWhere(o, me, ids)} GROUP BY pg.space_id
    UNION ALL
    SELECT 'page', pp.space_id, count(*)::int, min(pp.created_at) FROM page_proposals pp WHERE ${pagesWhere(o, me, ids)} GROUP BY pp.space_id
    UNION ALL
    SELECT CASE WHEN k.idempotency_key LIKE ${GARDEN_PAIR_PATTERNS.rendition} THEN 'mark' ELSE 'merge' END, pg.space_id, count(DISTINCT t.id)::int, min(t.created_at)
      FROM comment_threads t JOIN comments k ON k.thread_id = t.id JOIN pages pg ON pg.organisation_id = t.organisation_id AND pg.id = t.page_id
     WHERE ${pairsWhere(o, ids)} GROUP BY 1, 2`,
  );
  const perSpace = new Map<string, WaitingSpace>();
  for (const r of counted) {
    const kind = r.kind as WaitingKind;
    if (!kinds.has(kind)) continue;
    const s = bySpace.get(String(r.space_id));
    if (!s) continue;
    const entry = perSpace.get(s.id) ?? { id: s.id, slug: s.slug, name: s.name, counts: zero(), total: 0, oldest: new Date(String(r.oldest)) };
    entry.counts[kind] += Number(r.n);
    entry.total += Number(r.n);
    const oldest = new Date(String(r.oldest));
    if (oldest < entry.oldest) entry.oldest = oldest;
    perSpace.set(s.id, entry);
  }
  const waitingSpaces = [...perSpace.values()].sort((a, b) => a.oldest.getTime() - b.oldest.getTime() || a.name.localeCompare(b.name));
  const total = waitingSpaces.reduce((n, s) => n + s.total, 0);
  const limit = Math.max(0, Math.min(opts.limit ?? WAITING_LIST_MAX, WAITING_LIST_MAX));
  if (total === 0 || (limit === 0 && !opts.asked)) return { spaces: waitingSpaces, items: [], total, overdueDays };
  // Asked: every item (to the most one read lists), then only those this person is asked to review.
  const fetch = opts.asked ? WAITING_LIST_MAX : limit;
  const parents = new Map<string, string | null>();
  let capped = false;

  const now = opts.now ?? new Date();
  const aged = (since: Date) => {
    const ms = now.getTime() - since.getTime();
    return { days: Math.max(0, Math.floor(ms / DAY_MS)), overdue: ms > overdueDays * DAY_MS };
  };
  const spaceOf = (id: unknown) => {
    const s = bySpace.get(String(id))!;
    return { id: s.id, slug: s.slug, name: s.name };
  };
  const items: WaitingItem[] = [];

  if (kinds.has("suggestion")) {
    const found = await rows(
      db,
      sql`
      SELECT p.id, p.page_id, pg.title AS page_title, pg.space_id, p.proposer_id, u.name AS proposer_name, u.kind AS proposer_kind,
             p.source, p.note, p.created_at, p.credential_flagged, p.base_version,
             (SELECT max(v.number) FROM versions v WHERE v.page_id = p.page_id) AS current_version
        FROM proposals p
        JOIN pages pg ON pg.organisation_id = p.organisation_id AND pg.id = p.page_id
        JOIN users u ON u.organisation_id = p.organisation_id AND u.id = p.proposer_id
       WHERE ${suggestionsWhere(o, me, ids)}
       ORDER BY p.created_at, p.id LIMIT ${fetch}`,
    );
    if (found.length >= fetch) capped = true;
    const changes = new Map<string, Array<{ number: number; hash: string; preview: PreviewOp[] | null }>>();
    if (found.length) {
      for (const c of await rows(
        db,
        sql`SELECT proposal_id, number, hash, preview FROM proposal_changes
             WHERE proposal_id = ANY(${sql.param(found.map((r) => String(r.id)))}::text[]) AND decision IS NULL
             ORDER BY proposal_id, base_from, base_to, number`,
      )) {
        const list = changes.get(String(c.proposal_id)) ?? [];
        list.push({ number: Number(c.number), hash: String(c.hash), preview: (c.preview as PreviewOp[] | null) ?? null });
        changes.set(String(c.proposal_id), list);
      }
    }
    for (const r of found) {
      const since = new Date(String(r.created_at));
      const waiting = changes.get(String(r.id)) ?? [];
      const flagged = r.credential_flagged === true;
      const [from, to] = [Number(r.base_version), Number(r.current_version)];
      const moved = r.current_version != null && to !== from ? { from, to } : null;
      items.push({
        kind: "suggestion",
        id: String(r.id),
        space: spaceOf(r.space_id),
        page: { id: String(r.page_id), title: String(r.page_title) },
        title: String(r.page_title),
        other: null,
        by: { id: String(r.proposer_id), name: String(r.proposer_name), kind: r.proposer_kind === "agent" ? "agent" : "person" },
        fromAi: r.source === "mcp",
        reason: firstLine(r.note as string | null) ?? previewLine(waiting[0]?.preview),
        since,
        ...aged(since),
        href: `/p/${String(r.page_id)}/proposals/${String(r.id)}`,
        changes: waiting.map(({ number, hash }) => ({ number, hash })),
        credentialFlagged: flagged,
        moved,
        oneStep: waiting.length > 0 && !flagged && !moved,
      });
    }
  }

  if (kinds.has("page")) {
    const found = await rows(
      db,
      sql`
      SELECT pp.id, pp.space_id, pp.parent_id, pp.title, pp.note, pp.mcp_session_id, pp.created_at, pp.credential_flagged, pp.proposer_id, u.name AS proposer_name, u.kind AS proposer_kind,
             (SELECT p.title FROM pages p WHERE p.id = pp.parent_id AND p.space_id = pp.space_id AND p.trashed_at IS NULL) AS parent_title
        FROM page_proposals pp JOIN users u ON u.organisation_id = pp.organisation_id AND u.id = pp.proposer_id
       WHERE ${pagesWhere(o, me, ids)}
       ORDER BY pp.created_at, pp.id LIMIT ${fetch}`,
    );
    if (found.length >= fetch) capped = true;
    for (const r of found) {
      const since = new Date(String(r.created_at));
      const space = spaceOf(r.space_id);
      const flagged = r.credential_flagged === true;
      parents.set(String(r.id), (r.parent_id as string | null) ?? null);
      items.push({
        kind: "page",
        id: String(r.id),
        space,
        page: null,
        title: String(r.title),
        other: null,
        by: { id: String(r.proposer_id), name: String(r.proposer_name), kind: r.proposer_kind === "agent" ? "agent" : "person" },
        fromAi: r.mcp_session_id !== null,
        reason: firstLine(r.note as string | null) ?? (r.parent_title ? `A new page under ${String(r.parent_title)}` : "A new page at the top of the space"),
        since,
        ...aged(since),
        href: pageProposalPath(space.slug, String(r.id)),
        changes: [],
        credentialFlagged: flagged,
        moved: null,
        oneStep: !flagged,
      });
    }
  }

  if (kinds.has("mark") || kinds.has("merge")) {
    const only = !kinds.has("merge") ? sql`AND k.idempotency_key LIKE ${GARDEN_PAIR_PATTERNS.rendition}` : !kinds.has("mark") ? sql`AND k.idempotency_key LIKE ${GARDEN_PAIR_PATTERNS.merge}` : sql``;
    const found = await rows(
      db,
      sql`
      SELECT * FROM (
        SELECT DISTINCT ON (t.id) t.id, t.page_id, pg.title AS page_title, pg.space_id, t.created_at, k.idempotency_key AS key, k.body,
               k.author_id, u.name AS author_name, u.kind AS author_kind, k.mcp_session_id
          FROM comment_threads t
          JOIN comments k ON k.thread_id = t.id
          JOIN pages pg ON pg.organisation_id = t.organisation_id AND pg.id = t.page_id
          JOIN users u ON u.organisation_id = k.organisation_id AND u.id = k.author_id
         WHERE ${pairsWhere(o, ids)} ${only}
         ORDER BY t.id, k.created_at
      ) x ORDER BY x.created_at, x.id LIMIT ${fetch}`,
    );
    if (found.length >= fetch) capped = true;
    const pairs = found.map((r) => ({ r, what: pairOf(String(r.key))! }));
    for (const { r, what } of pairs) {
      const since = new Date(String(r.created_at));
      const other = await otherEnd(db, { what, key: String(r.key), body: String(r.body), pageId: String(r.page_id), spaceId: String(r.space_id) });
      items.push({
        kind: what === "rendition" ? "mark" : "merge",
        id: String(r.id),
        space: spaceOf(r.space_id),
        page: { id: String(r.page_id), title: String(r.page_title) },
        title: String(r.page_title),
        other,
        by: { id: String(r.author_id), name: String(r.author_name), kind: r.author_kind === "agent" ? "agent" : "person" },
        fromAi: r.author_kind === "agent" || r.mcp_session_id !== null,
        reason: pairReason(String(r.body)),
        since,
        ...aged(since),
        href: `/p/${String(r.page_id)}#thread-${String(r.id)}`,
        changes: [],
        credentialFlagged: false,
        moved: null,
        oneStep: what === "rendition" && other !== null,
      });
    }
  }

  items.sort((a, b) => a.since.getTime() - b.since.getTime() || a.id.localeCompare(b.id));
  if (!opts.asked) return { spaces: waitingSpaces, items: items.slice(0, limit), total, overdueDays };

  // Only what this person is asked to review, the counts made from that: a summary pushes, so it follows `review_asks`.
  const askedOf = new Map<string, Promise<string[]>>();
  const asks = (i: WaitingItem) => {
    const parent = parents.get(i.id) ?? null;
    const key = `${i.kind === "page" ? `page:${parent}` : i.page!.id}:${i.space.id}:${i.by.id}`;
    if (!askedOf.has(key)) {
      askedOf.set(
        key,
        i.kind === "page"
          ? pageProposalReviewersOf(db, { organisationId: o, spaceId: i.space.id, parentId: parent, proposerId: i.by.id })
          : reviewersOf(db, { organisationId: o, pageId: i.page!.id, spaceId: i.space.id, proposerId: i.by.id }),
      );
    }
    return askedOf.get(key)!;
  };
  const kept: WaitingItem[] = [];
  for (const i of items) if ((await asks(i)).includes(me)) kept.push(i);
  const mine = new Map<string, WaitingSpace>();
  for (const i of kept) {
    const entry = mine.get(i.space.id) ?? { ...i.space, counts: zero(), total: 0, oldest: i.since };
    entry.counts[i.kind]++;
    entry.total++;
    if (i.since < entry.oldest) entry.oldest = i.since;
    mine.set(i.space.id, entry);
  }
  const askedSpaces = [...mine.values()].sort((a, b) => a.oldest.getTime() - b.oldest.getTime() || a.name.localeCompare(b.name));
  return { spaces: askedSpaces, items: kept.slice(0, limit), total: kept.length, overdueDays, atLeast: capped };
}

/**
 * The other page of a gardener's pair, in the same space and live, proved against the thread's key (./garden.ts): the
 * doc a file is another format of (found by the title the comment names), or the page a merge keeps (by its id). Null
 * when the words name nothing, or no page they name makes the key (renamed since, moved, in the trash).
 */
export async function otherEnd(db: DbOrTx, p: { what: "rendition" | "merge"; key: string; body: string; pageId: string; spaceId: string }): Promise<{ id: string; title: string } | null> {
  const named = namedIn(p.what, p.body);
  if (!named) return null;
  const found = await rows(
    db,
    "title" in named
      ? sql`SELECT id, title FROM pages WHERE space_id = ${p.spaceId} AND title = ${named.title} AND kind = 'doc' AND trashed_at IS NULL AND id <> ${p.pageId} ORDER BY id LIMIT 20`
      : sql`SELECT id, title FROM pages WHERE space_id = ${p.spaceId} AND id = ${named.id} AND kind = 'doc' AND trashed_at IS NULL`,
  );
  const hit = found.find((r) => gardenPairKey(p.what, p.pageId, String(r.id)) === p.key);
  return hit ? { id: String(hit.id), title: String(hit.title) } : null;
}
