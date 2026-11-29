/**
 * Proposed pages (build phase release 3, item 6; design §6.7, §8.3; 0060): where a space's type lets AI only suggest,
 * an AI's new doc waits as a proposed page until a person who edits the space accepts it into the tree, or declines it.
 * Until then it is in no tree, search, graph or link: it is a row of its own (`page_proposals`), never a page.
 *
 * - **Filing** (`proposeNewPage`, MCP's `save_page` making a doc where its caller may only suggest): the space as the
 *   caller reads it (§7.5: a space they cannot read is not found), its type's reach (where AI only reads, nothing is
 *   filed), its `suggestions_from` (as a suggestion on a page is), a live parent in it, and the doc's size. Kept once per
 *   idempotency key: a retry answers the first proposal, and the key on another request is refused. At most
 *   `LIBRARY_OPEN_PROPOSALS_PER_PAGE` wait in a space at once, the limit a page has for suggestions.
 * - **Keys reserve nothing.** A proposed page with a key holds no key until it is accepted. The same proposer's next
 *   keyed save of that key in that space, while the first waits, supersedes it (`superseded`), so a reviewer only ever
 *   sees the newest, unless it says exactly what the waiting one says, which then still waits (`unchanged`); a person or an agent who may write can make a page with the key meanwhile, and accepting then
 *   makes the page without it (`keyLeftOff`).
 * - **Accepting** (a person who edits the space; an AI never accepts) makes the page where it was proposed (at the top
 *   of the space when its parent has gone) and its first version, on channel `proposal`, with the proposer and the
 *   reviewer as its authors and the proposer's MCP session: reverting that session trashes the page, as it would a page
 *   the AI made itself. **Declining** makes nothing, and drops the text.
 * - **Telling people:** reviewers by the space's `review_asks` when it is filed, and a person who proposed it when it is
 *   decided, through the notice lane (`library.deliver.notice.proposal`, lib/notifications/fanout/page-proposal.ts).
 */
import { createHash } from "node:crypto";
import { findCredentials } from "@codefox/shared/files/credentials.ts";
import { and, asc, eq, sql } from "drizzle-orm";
import { env, togetherSettings } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { pageProposals, pages, users, writeReceipts, type PageProposalStatus } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { writtenByBrain } from "@/lib/brain/identity";
import { outsideSourceOfAccepted } from "@/lib/brain/outside";
import { OVERVIEW_KEY } from "@/lib/brain/page/key";
import { classifyPage } from "@/lib/pages/classification";
import { markUntrusted } from "@/lib/write/untrusted";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { keyHolder } from "@/lib/pages/keys";
import { cleanTitle, insertPage, lockSpace } from "@/lib/pages/write";
import { archivedRefusal, canEditPages, getSpace, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { agentsIn } from "@/lib/spaces/types";
import { aiReadOnly, askedTail, spaceForAiWrite, type Actor, type Asked } from "@/lib/write/access";
import { maxDocBytes } from "@/lib/write/doc";
import { insertVersion } from "@/lib/write/versions";
import { SUGGEST_FORBIDDEN } from "./access";
import { gardenKeyRefusal } from "@/lib/waiting/garden";

export type NewPageRefused =
  | { ok: false; reason: "not-found" | "mirrored" | "too-large" | "too-many" | "invalid-idempotency-key" | "idempotency-key-reused"; message: string }
  | { ok: false; reason: "forbidden"; message: string; who?: "admins" };

export interface PageProposed {
  ok: true;
  proposalId: string;
  spaceId: string;
  title: string;
  parentId: string | null;
  key: string | null;
  credentialFlagged: boolean;
  /** Where a person reviews it, on this install. */
  reviewPath: string;
  /** The same proposer's waiting proposals of the same key, superseded by this one. */
  superseded: string[];
  /** A keyed save saying exactly what the proposal waiting for its key says: that one is answered, and nothing is filed. */
  unchanged?: boolean;
  /** True when this answer is the proposal an earlier call with the same idempotency key filed. */
  replayed: boolean;
}

export interface NewPageInput {
  actor: Actor;
  viewer: Viewer;
  spaceId: string;
  parentId: string | null;
  title: string;
  markdown: string;
  note?: string | null;
  /** The key the page is to have once accepted (0047's rule, checked by the caller). */
  pageKey?: string | null;
  idempotencyKey: string;
  mcpSessionId?: string | null;
  /** What the caller sent, where `markdown` is not it (`save_page`'s `link_mentions`, H18): what the request hash reads. */
  asked?: Asked;
}

const NOT_FOUND = { ok: false, reason: "not-found", message: "There is no space or page with that id that you can open." } as const;
const KEY_REUSED = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different request. Send a new key with each new page, and the same key only to retry.",
} as const;

/** A proposed page's review, on this install: under its space. */
export const pageProposalPath = (spaceSlug: string, proposalId: string) => `/s/${spaceSlug}/proposed/${proposalId}`;

function requestHash(input: NewPageInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "new-page",
        input.spaceId,
        input.parentId,
        input.title,
        input.asked?.markdown ?? input.markdown,
        input.note ?? null,
        input.pageKey ?? null,
        input.mcpSessionId ?? null,
        ...askedTail(input.asked?.linkMentions),
      ]),
    )
    .digest("hex");
}

/** A proposal as filed, for its answer. */
function proposedAnswer(row: typeof pageProposals.$inferSelect, slug: string, replayed: boolean, superseded: string[] = [], unchanged = false): PageProposed {
  return {
    ...(unchanged ? { unchanged: true } : {}),
    ok: true,
    proposalId: row.id,
    spaceId: row.spaceId,
    title: row.title,
    parentId: row.parentId,
    key: row.pageKey,
    credentialFlagged: row.credentialFlagged,
    reviewPath: pageProposalPath(slug, row.id),
    superseded,
    replayed,
  };
}

/** Whether the caller may propose a page here, or why not: the type's reach, then the space's `suggestions_from`. */
async function proposeRefusal(dbx: DbOrTx, space: SpaceView, actorId: string): Promise<NewPageRefused | null> {
  if (space.kind === "mirrored") return { ok: false, reason: "mirrored", message: mirroredRefusal(await spaceMirrorPlace(dbx, space.id)) };
  const reach = aiReadOnly({ kind: space.kind, ownerId: space.ownerId, aiWritesDirectly: space.aiWritesDirectly, agents: agentsIn(space), typePlural: space.type?.plural ?? null }, actorId);
  if (reach) return reach;
  const collaboration = (await spaceCollaboration(dbx, space.id)) ?? COLLABORATION_DEFAULTS;
  return allowedFrom(collaboration.suggestionsFrom, space.right) ? null : { ok: false, reason: "forbidden", message: SUGGEST_FORBIDDEN };
}

const parentIs = (parentId: string | null) => (parentId ? eq(pageProposals.parentId, parentId) : sql`${pageProposals.parentId} IS NULL`);

/** Files an AI's new doc as a proposed page. The caller has decided it cannot land as a page here (§8.3). */
export async function proposeNewPage(input: NewPageInput, db: Db = getDb()): Promise<PageProposed | NewPageRefused> {
  const { viewer, actor } = input;
  if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200) {
    return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every write." };
  }
  const reserved = gardenKeyRefusal(input.idempotencyKey, input.mcpSessionId);
  if (reserved) return { ok: false, reason: "invalid-idempotency-key", message: reserved };
  if (Buffer.byteLength(input.markdown) > maxDocBytes()) {
    return { ok: false, reason: "too-large", message: `A doc holds at most ${env().LIBRARY_MAX_DOC_MB} MB of text. Split it into several pages, or save it as a file.` };
  }
  const space = await getSpace(db, viewer, { id: input.spaceId });
  if (!space) return NOT_FOUND;
  // 0094: an archived space takes no new page, proposed or not, from anyone.
  if (space.archivedAt) return { ok: false, reason: "forbidden", message: archivedRefusal(space.name) };
  const hash = requestHash(input);
  const mine = and(eq(pageProposals.organisationId, viewer.organisationId), eq(pageProposals.proposerId, actor.id), eq(pageProposals.idempotencyKey, input.idempotencyKey));
  const [prior] = await db.select().from(pageProposals).where(mine);
  if (prior) return prior.requestHash === hash && prior.spaceId === space.id ? proposedAnswer(prior, space.slug, true) : KEY_REUSED;
  // A key a write of theirs already used is theirs for that write.
  const [written] = await db
    .select({ key: writeReceipts.idempotencyKey })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, viewer.organisationId), eq(writeReceipts.actorId, actor.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey)));
  if (written) return KEY_REUSED;

  return db.transaction(async (tx) => {
    // The space's row held as the write path holds it, so a manager changing who may suggest waits for this; and its
    // tree lock, so the same key's proposals from one proposer queue behind each other.
    await spaceForAiWrite(tx, space.id, { lock: true });
    await lockSpace(tx, space.id);
    const now = await getSpace(tx, viewer, { id: space.id });
    if (!now) return NOT_FOUND;
    const no = await proposeRefusal(tx, now, actor.id);
    if (no) return no;
    if (input.parentId) {
      const [parent] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.id, input.parentId), eq(pages.spaceId, space.id), sql`${pages.trashedAt} IS NULL`));
      if (!parent) return NOT_FOUND;
    }
    // Retried at once, by a call racing this one: the first answers.
    const [raced] = await tx.select().from(pageProposals).where(mine);
    if (raced) return raced.requestHash === hash ? proposedAnswer(raced, space.slug, true) : KEY_REUSED;

    // The limit counts what will wait once this is filed: the same proposer's waiting ones of this key give way to it.
    const sameKey = input.pageKey
      ? and(eq(pageProposals.spaceId, space.id), eq(pageProposals.proposerId, actor.id), eq(pageProposals.pageKey, input.pageKey), eq(pageProposals.status, "open"))
      : null;
    const [{ n }] = (await tx.execute(sql`
      SELECT count(*)::int AS n FROM page_proposals
       WHERE space_id = ${space.id} AND status = 'open'
         AND NOT (${input.pageKey ?? null}::text IS NOT NULL AND proposer_id = ${actor.id} AND page_key = ${input.pageKey ?? null}::text)`)) as unknown as [{ n: number }];
    const limit = togetherSettings().openProposalsPerPage;
    if (n >= limit) {
      return { ok: false, reason: "too-many", message: `${limit} suggested pages already wait for review in this space. Once some are reviewed, suggest it again.` } as const;
    }
    // Exactly what the waiting one says (a job saving its key every run): that one still waits, and its reviewers are not told again.
    if (sameKey) {
      const [same] = await tx
        .select()
        .from(pageProposals)
        .where(and(sameKey, eq(pageProposals.title, cleanTitle(input.title)), eq(pageProposals.markdown, input.markdown), parentIs(input.parentId)));
      if (same && (same.note ?? null) === (input.note?.trim().slice(0, 2000) || null)) return proposedAnswer(same, space.slug, false, [], true);
    }
    const superseded = sameKey
      ? (
          await tx
            .update(pageProposals)
            .set({ status: "superseded", markdown: null, decidedBy: actor.id, decidedAt: sql`now()`, updatedAt: sql`now()` })
            .where(sameKey)
            .returning({ id: pageProposals.id })
        ).map((r) => r.id)
      : [];

    const [row] = await tx
      .insert(pageProposals)
      .values({
        id: newId("ppr"),
        organisationId: viewer.organisationId,
        spaceId: space.id,
        parentId: input.parentId,
        title: cleanTitle(input.title),
        pageKey: input.pageKey ?? null,
        markdown: input.markdown,
        note: input.note?.trim().slice(0, 2000) || null,
        proposerId: actor.id,
        mcpSessionId: input.mcpSessionId ?? null,
        credentialFlagged: findCredentials(input.markdown).length > 0,
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
      })
      .returning();
    await enqueueDelivery(tx, "library.deliver.notice.proposal", { organisationId: viewer.organisationId, pageProposalId: row!.id, event: "opened" }, { idempotencyKey: `page-proposal.opened:${row!.id}` });
    return proposedAnswer(row!, space.slug, false, superseded);
  });
}

export interface PageProposalView {
  id: string;
  spaceId: string;
  title: string;
  parent: { id: string; title: string } | null;
  key: string | null;
  status: PageProposalStatus;
  /** The proposed text while it waits; null once decided, or withheld from an agent while it holds a credential. */
  markdown: string | null;
  withheld: boolean;
  note: string | null;
  proposer: { id: string; name: string; kind: "person" | "agent" };
  fromAi: boolean;
  credentialFlagged: boolean;
  pageId: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

const viewColumns = {
  id: pageProposals.id,
  spaceId: pageProposals.spaceId,
  title: pageProposals.title,
  parentId: pageProposals.parentId,
  parentTitle: sql<string | null>`(SELECT p.title FROM pages p WHERE p.id = ${pageProposals.parentId} AND p.space_id = ${pageProposals.spaceId} AND p.trashed_at IS NULL)`,
  key: pageProposals.pageKey,
  status: pageProposals.status,
  markdown: pageProposals.markdown,
  note: pageProposals.note,
  proposerId: pageProposals.proposerId,
  proposerName: users.name,
  proposerKind: users.kind,
  mcpSessionId: pageProposals.mcpSessionId,
  credentialFlagged: pageProposals.credentialFlagged,
  pageId: pageProposals.pageId,
  createdAt: pageProposals.createdAt,
  decidedAt: pageProposals.decidedAt,
};

function viewOf(r: Awaited<ReturnType<typeof rowsOf>>[number], viewer: Viewer): PageProposalView {
  const withheld = r.credentialFlagged && viewer.kind === "agent" && r.markdown !== null;
  return {
    id: r.id,
    spaceId: r.spaceId,
    title: r.title,
    parent: r.parentId && r.parentTitle ? { id: r.parentId, title: r.parentTitle } : null,
    key: r.key,
    status: r.status,
    markdown: withheld ? null : r.markdown,
    withheld,
    note: r.note,
    proposer: { id: r.proposerId, name: r.proposerName, kind: r.proposerKind },
    fromAi: r.mcpSessionId !== null,
    credentialFlagged: r.credentialFlagged,
    pageId: r.pageId,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
  };
}

const rowsOf = (dbx: DbOrTx, where: ReturnType<typeof and>) =>
  dbx
    .select(viewColumns)
    .from(pageProposals)
    .innerJoin(users, and(eq(users.organisationId, pageProposals.organisationId), eq(users.id, pageProposals.proposerId)))
    .where(where)
    .orderBy(asc(pageProposals.createdAt), asc(pageProposals.id));

/** The pages proposed in a space the viewer reads that wait for review, oldest first; null for a space they cannot read. */
export async function waitingPageProposals(dbx: DbOrTx, viewer: Viewer, spaceId: string): Promise<PageProposalView[] | null> {
  if (!(await getSpace(dbx, viewer, { id: spaceId }))) return null;
  return (await rowsOf(dbx, and(eq(pageProposals.organisationId, viewer.organisationId), eq(pageProposals.spaceId, spaceId), eq(pageProposals.status, "open")))).map((r) => viewOf(r, viewer));
}

/** How many pages wait for review in each of these spaces (the caller reads them all); a space with none is absent. */
export async function waitingCounts(dbx: DbOrTx, organisationId: string, spaceIds: string[]): Promise<Map<string, number>> {
  if (!spaceIds.length) return new Map();
  const rows = (await dbx.execute(sql`
    SELECT space_id, count(*)::int AS n FROM page_proposals
     WHERE organisation_id = ${organisationId} AND status = 'open' AND space_id = ANY(${sql.param(spaceIds)}::text[])
     GROUP BY space_id`)) as unknown as Array<{ space_id: string; n: number }>;
  return new Map(rows.map((r) => [r.space_id, r.n]));
}

export interface PageProposalReview {
  space: SpaceView;
  proposal: PageProposalView;
  /** A person who edits the space, while it waits. */
  canReview: boolean;
  isProposer: boolean;
}

/** Where an accepted proposed page's own address leads: the page it became. Null for one still open or decided otherwise. */
export const acceptedPagePath = (p: { status: PageProposalStatus; pageId: string | null }): string | null => (p.status === "accepted" && p.pageId ? `/p/${p.pageId}` : null);

/** One proposed page in a space the viewer reads, by its space's slug; null when either is missing or unreadable. */
export async function pageProposalReview(dbx: DbOrTx, viewer: Viewer, spaceSlug: string, proposalId: string): Promise<PageProposalReview | null> {
  const space = await getSpace(dbx, viewer, { slug: spaceSlug });
  if (!space) return null;
  const [row] = await rowsOf(dbx, and(eq(pageProposals.organisationId, viewer.organisationId), eq(pageProposals.spaceId, space.id), eq(pageProposals.id, proposalId)));
  if (!row) return null;
  const proposal = viewOf(row, viewer);
  return { space, proposal, canReview: proposal.status === "open" && (viewer.kind ?? "person") === "person" && canEditPages(space), isProposer: row.proposerId === viewer.id };
}

export type PageDecided = { ok: true; proposalId: string; status: PageProposalStatus; pageId: string | null; keyLeftOff: string | null; parentGone: boolean; replayed: boolean };
export type PageDecideRefused = { ok: false; reason: "not-found" | "forbidden" | "closed"; message: string };

const NO_PROPOSAL = { ok: false, reason: "not-found", message: "There is no suggested page with that id that you can open." } as const;
const REVIEW_IS_AN_EDITORS = { ok: false, reason: "forbidden", message: "Only a person who can edit this space accepts or declines the pages suggested in it." } as const;

/** The proposal under its row lock, with the reviewer's own view of its space: a person who edits it. */
async function forReview(tx: Tx, viewer: Viewer, proposalId: string) {
  const [row] = await tx
    .select()
    .from(pageProposals)
    .where(and(eq(pageProposals.organisationId, viewer.organisationId), eq(pageProposals.id, proposalId)))
    .for("update");
  if (!row) return { refused: NO_PROPOSAL } as const;
  const space = await getSpace(tx, viewer, { id: row.spaceId });
  if (!space) return { refused: NO_PROPOSAL } as const;
  if ((viewer.kind ?? "person") !== "person" || !canEditPages(space)) return { refused: REVIEW_IS_AN_EDITORS } as const;
  return { row, space } as const;
}

const closedAnswer = (row: typeof pageProposals.$inferSelect): PageDecided | PageDecideRefused =>
  ({ ok: false, reason: "closed", message: `This suggested page was ${row.status === "accepted" ? "accepted" : row.status === "rejected" ? "declined" : row.status} already.` }) as const;

/** A person accepts a proposed page: the page and its first version, as the proposer's AI session (see the header). */
export async function acceptPageProposal(input: { viewer: Viewer; proposalId: string }, db: Db = getDb()): Promise<PageDecided | PageDecideRefused> {
  const { viewer } = input;
  return db.transaction(async (tx) => {
    const found = await forReview(tx, viewer, input.proposalId);
    if ("refused" in found) return found.refused!;
    const { row, space } = found;
    if (row.status === "accepted") return { ok: true, proposalId: row.id, status: row.status, pageId: row.pageId, keyLeftOff: null, parentGone: false, replayed: true };
    if (row.status !== "open" || row.markdown === null) return closedAnswer(row);
    await lockSpace(tx, space.id);
    const [parent] = row.parentId
      ? await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.id, row.parentId), eq(pages.spaceId, space.id), sql`${pages.trashedAt} IS NULL`))
      : [];
    const taken = row.pageKey ? await keyHolder(tx, space.id, row.pageKey) : null;
    const pageId = await insertPage(tx, { organisationId: viewer.organisationId, spaceId: space.id, parentId: parent?.id ?? null, title: row.title, kind: "doc", key: taken ? null : row.pageKey });
    await insertVersion(tx, {
      organisationId: viewer.organisationId,
      pageId,
      markdown: row.markdown,
      authorIds: [row.proposerId, viewer.id],
      channel: "proposal",
      mcpSessionId: row.mcpSessionId,
      note: row.note,
    });
    // The brain's overview (H6) is internal from the start, so a room refuses it: marked in the acceptance, by the
    // person accepting (who edits the space), since the brain that proposed it may only suggest there and could not
    // mark it. Only the brain's (by its proposer and session, `wroteAsBrain`, whichever agent it acted as when it
    // proposed): another proposer's page keyed `overview` is marked as its people choose.
    if (row.pageKey === OVERVIEW_KEY && !taken && (await writtenByBrain(tx, viewer.organisationId, row.proposerId, row.mcpSessionId))) {
      await classifyPage(tx, { viewer, kind: "person" }, pageId, { audience: "internal" }, "screen");
    }
    // The brain's text drawn from words written outside the organisation (its overview, a call's page, a briefing citing
    // one) is marked so, as each version the brain itself writes of such a page is (lib/brain/outside.ts). An overview
    // only where it took the key; a call's notes and a briefing whatever became of the key.
    const source = row.pageKey === OVERVIEW_KEY && taken ? null : await outsideSourceOfAccepted(tx, { organisationId: viewer.organisationId, key: row.pageKey, markdown: row.markdown, proposerId: row.proposerId, mcpSessionId: row.mcpSessionId });
    if (source) await markUntrusted(tx, { organisationId: viewer.organisationId, pageId, version: 1 }, source);
    await tx
      .update(pageProposals)
      .set({ status: "accepted", markdown: null, pageId, decidedBy: viewer.id, decidedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(pageProposals.id, row.id));
    await tellProposer(tx, row, viewer.id);
    return { ok: true, proposalId: row.id, status: "accepted", pageId, keyLeftOff: taken ? row.pageKey : null, parentGone: !!row.parentId && !parent, replayed: false };
  });
}

/** A person declines a proposed page: nothing is made, and its text goes. */
export async function declinePageProposal(input: { viewer: Viewer; proposalId: string }, db: Db = getDb()): Promise<PageDecided | PageDecideRefused> {
  const { viewer } = input;
  return db.transaction(async (tx) => {
    const found = await forReview(tx, viewer, input.proposalId);
    if ("refused" in found) return found.refused!;
    const { row } = found;
    if (row.status === "rejected") return { ok: true, proposalId: row.id, status: row.status, pageId: null, keyLeftOff: null, parentGone: false, replayed: true };
    if (row.status !== "open") return closedAnswer(row);
    await tx
      .update(pageProposals)
      .set({ status: "rejected", markdown: null, decidedBy: viewer.id, decidedAt: sql`now()`, updatedAt: sql`now()` })
      .where(eq(pageProposals.id, row.id));
    await tellProposer(tx, row, viewer.id);
    return { ok: true, proposalId: row.id, status: "rejected", pageId: null, keyLeftOff: null, parentGone: false, replayed: false };
  });
}

/**
 * A reverted session's waiting proposed pages, withdrawn (lib/ai-sessions/proposals.ts): each one the session filed in a
 * space the reverter edits, or that they filed themselves. Answers how many went.
 */
export async function withdrawSessionPageProposals(db: Db, input: { organisationId: string; sessionId: string; by: Actor }): Promise<number> {
  const [me] = await db.select({ role: users.role }).from(users).where(and(eq(users.organisationId, input.organisationId), eq(users.id, input.by.id)));
  if (!me) return 0;
  const viewer: Viewer = { id: input.by.id, organisationId: input.organisationId, role: me.role, kind: input.by.kind };
  const open = await db
    .select({ id: pageProposals.id, spaceId: pageProposals.spaceId, proposerId: pageProposals.proposerId })
    .from(pageProposals)
    .where(and(eq(pageProposals.organisationId, input.organisationId), eq(pageProposals.mcpSessionId, input.sessionId), eq(pageProposals.status, "open")));
  let withdrawn = 0;
  for (const p of open) {
    const space = await getSpace(db, viewer, { id: p.spaceId });
    if (!space || (p.proposerId !== viewer.id && !canEditPages(space))) continue;
    const done = await db
      .update(pageProposals)
      .set({ status: "withdrawn", markdown: null, decidedBy: viewer.id, decidedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(pageProposals.id, p.id), eq(pageProposals.status, "open")))
      .returning({ id: pageProposals.id });
    withdrawn += done.length;
  }
  return withdrawn;
}

/** A decided proposal's proposer is told, if a person and not the one who decided it. */
async function tellProposer(tx: Tx, row: typeof pageProposals.$inferSelect, reviewerId: string): Promise<void> {
  if (row.proposerId === reviewerId) return;
  const [proposer] = await tx.select({ kind: users.kind }).from(users).where(and(eq(users.organisationId, row.organisationId), eq(users.id, row.proposerId)));
  if (proposer?.kind !== "person") return;
  await enqueueDelivery(tx, "library.deliver.notice.proposal", { organisationId: row.organisationId, pageProposalId: row.id, event: "decided" }, { idempotencyKey: `page-proposal.decided:${row.id}` });
}
