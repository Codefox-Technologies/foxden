/**
 * A page's proposals as its readers see them (design §6.7, §7.5). Every read starts
 * from the page (`getPage`, through `readableSpace`), so a page someone cannot read, or one in the trash,
 * has no proposals for them, and a proposal is looked up within its page and organisation. Nothing here
 * reaches a share, a room, search or the graph: proposals are read only on the page's own screens and over
 * MCP.
 *
 * A credential-flagged proposal (§16.4) is shown to people and withheld from an agent identity: its text
 * and its changes' sides are null, and `withheld` says why.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { proposalChanges, proposals, users, type ChangeDecision, type ChangeResolution, type ProposalSource, type ProposalStatus } from "@/lib/db/schema";
import { getPage, type PageView } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import type { ActorKind } from "@/lib/write/access";
import { latestVersion, versionText } from "@/lib/write/versions";
import type { LiveThread } from "@/lib/comments/live";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { changesBetween, conflictsOf, type Conflict } from "./changes";
import { reviewThreadsOf } from "./threads";

/** Who is reading: a person, or an agent identity (which never reads a flagged proposal's text). */
export type ProposalReader = Viewer & { kind?: ActorKind };

export interface ProposalChange {
  number: number;
  hash: string;
  /** Where it sits in the base: blocks [baseFrom, baseTo). */
  baseFrom: number;
  baseTo: number;
  /** Null when withheld, or removed after `LIBRARY_CLOSED_PROPOSAL_DAYS`. */
  baseMarkdown: string | null;
  proposedMarkdown: string | null;
  decision: ChangeDecision | null;
  resolution: ChangeResolution | null;
  decidedBy: string | null;
  appliedVersion: number | null;
}

export interface ProposalSummary {
  id: string;
  pageId: string;
  proposer: { id: string; name: string; kind: ActorKind };
  source: ProposalSource;
  mcpSessionId: string | null;
  status: ProposalStatus;
  baseVersion: number;
  note: string | null;
  credentialFlagged: boolean;
  /** Its text and changes are withheld from this reader (a flagged proposal, read by an agent). */
  withheld: boolean;
  createdAt: Date;
  updatedAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  decidedVersion: number | null;
  /** How many of its changes wait, were accepted, and were turned down. */
  counts: { waiting: number; accepted: number; rejected: number };
}

export interface Proposal extends ProposalSummary {
  markdown: string | null;
  changes: ProposalChange[];
}

/** The page, when the reader may see its proposals: readable, a doc, and not in the trash. */
async function pageFor(db: DbOrTx, reader: ProposalReader, pageId: string): Promise<PageView | null> {
  const page = await getPage(db, reader, pageId);
  return page && !page.trashedAt && page.kind === "doc" ? page : null;
}

const summaryColumns = {
  id: proposals.id,
  pageId: proposals.pageId,
  proposerId: proposals.proposerId,
  proposerName: users.name,
  proposerKind: users.kind,
  source: proposals.source,
  mcpSessionId: proposals.mcpSessionId,
  status: proposals.status,
  baseVersion: proposals.baseVersion,
  note: proposals.note,
  credentialFlagged: proposals.credentialFlagged,
  createdAt: proposals.createdAt,
  updatedAt: proposals.updatedAt,
  decidedAt: proposals.decidedAt,
  decidedBy: proposals.decidedBy,
  decidedVersion: proposals.decidedVersion,
  waiting: sql<number>`(SELECT count(*)::int FROM ${proposalChanges} c WHERE c.proposal_id = ${proposals.id} AND c.decision IS NULL)`,
  accepted: sql<number>`(SELECT count(*)::int FROM ${proposalChanges} c WHERE c.proposal_id = ${proposals.id} AND c.decision = 'accepted')`,
  rejected: sql<number>`(SELECT count(*)::int FROM ${proposalChanges} c WHERE c.proposal_id = ${proposals.id} AND c.decision = 'rejected')`,
};

type SummaryRow = { [K in keyof typeof summaryColumns]: unknown } & Record<string, unknown>;

function summary(r: SummaryRow, reader: ProposalReader): ProposalSummary {
  const row = r as unknown as Omit<ProposalSummary, "proposer" | "counts" | "withheld"> & { proposerId: string; proposerName: string; proposerKind: ActorKind; waiting: number; accepted: number; rejected: number };
  return {
    id: row.id,
    pageId: row.pageId,
    proposer: { id: row.proposerId, name: row.proposerName, kind: row.proposerKind },
    source: row.source,
    mcpSessionId: row.mcpSessionId,
    status: row.status,
    baseVersion: row.baseVersion,
    note: row.note,
    credentialFlagged: row.credentialFlagged,
    withheld: row.credentialFlagged && reader.kind === "agent",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    decidedAt: row.decidedAt,
    decidedBy: row.decidedBy,
    decidedVersion: row.decidedVersion,
    counts: { waiting: row.waiting, accepted: row.accepted, rejected: row.rejected },
  };
}

/**
 * The page's proposals for this reader, newest first: those waiting for review (an open one with a change
 * still waiting), or every one. Null when the page is not theirs to read. With `text`, each carries its
 * text and changes.
 */
export async function proposalsOf(db: DbOrTx, reader: ProposalReader, pageId: string, opts: { status?: "waiting" | "all"; text?: boolean } = {}): Promise<Proposal[] | null> {
  const page = await pageFor(db, reader, pageId);
  if (!page) return null;
  const waitingOnly = (opts.status ?? "waiting") === "waiting";
  const rows = await db
    .select({ ...summaryColumns, markdown: proposals.markdown })
    .from(proposals)
    .innerJoin(users, and(eq(users.organisationId, proposals.organisationId), eq(users.id, proposals.proposerId)))
    .where(
      and(
        eq(proposals.organisationId, reader.organisationId),
        eq(proposals.pageId, page.id),
        ...(waitingOnly ? [eq(proposals.status, "open"), sql`EXISTS (SELECT 1 FROM ${proposalChanges} c WHERE c.proposal_id = ${proposals.id} AND c.decision IS NULL)`] : []),
      ),
    )
    .orderBy(desc(proposals.updatedAt), desc(proposals.id));
  const changes = opts.text && rows.length ? await changesOf(db, rows.map((r) => r.id)) : new Map<string, ProposalChange[]>();
  return rows.map((r) => {
    const s = summary(r, reader);
    return { ...s, markdown: s.withheld ? null : r.markdown, changes: (changes.get(r.id) ?? []).map((c) => (s.withheld ? { ...c, baseMarkdown: null, proposedMarkdown: null } : c)) };
  });
}

async function changesOf(db: DbOrTx, ids: string[]): Promise<Map<string, ProposalChange[]>> {
  const rows = await db
    .select({
      proposalId: proposalChanges.proposalId,
      number: proposalChanges.number,
      hash: proposalChanges.hash,
      baseFrom: proposalChanges.baseFrom,
      baseTo: proposalChanges.baseTo,
      baseMarkdown: proposalChanges.baseMarkdown,
      proposedMarkdown: proposalChanges.proposedMarkdown,
      decision: proposalChanges.decision,
      resolution: proposalChanges.resolution,
      decidedBy: users.name,
      appliedVersion: proposalChanges.appliedVersion,
    })
    .from(proposalChanges)
    .leftJoin(users, and(eq(users.organisationId, proposalChanges.organisationId), eq(users.id, proposalChanges.decidedBy)))
    .where(inArray(proposalChanges.proposalId, ids))
    .orderBy(asc(proposalChanges.baseFrom), asc(proposalChanges.baseTo), asc(proposalChanges.number));
  const out = new Map<string, ProposalChange[]>();
  for (const { proposalId, ...c } of rows) out.set(proposalId, [...(out.get(proposalId) ?? []), c]);
  return out;
}

/** One change on the review screen: as stored, with its conflict when the page has moved on in its passage, and its review threads. */
export interface ReviewChange extends ProposalChange {
  conflict: Conflict | null;
  threads: LiveThread[];
}

export interface Review {
  page: PageView;
  proposal: Omit<Proposal, "changes"> & { changes: ReviewChange[] };
  /** The page's version now: "based on version 7; the page is at 9". */
  currentVersion: number | null;
  /** Changes still waiting that conflict with the page's edits since the base. */
  conflicts: number;
  /** The reader edits the page, so reviews it. */
  canReview: boolean;
  /** The reader made it, so may withdraw it while it is open. */
  isProposer: boolean;
  /** Threads on the suggestion as a whole, or on a change since revised away (each change carries its own). */
  threads: LiveThread[];
  /** The space lets the reader comment (`comments_from`): they start and answer review threads. */
  canComment: boolean;
}

/** A proposal on its review screen, or null when it is not on this page or not this reader's to see. */
export async function proposalReview(db: DbOrTx, reader: ProposalReader, pageId: string, proposalId: string): Promise<Review | null> {
  const page = await pageFor(db, reader, pageId);
  if (!page) return null;
  const [row] = await db
    .select({ ...summaryColumns, markdown: proposals.markdown })
    .from(proposals)
    .innerJoin(users, and(eq(users.organisationId, proposals.organisationId), eq(users.id, proposals.proposerId)))
    .where(and(eq(proposals.organisationId, reader.organisationId), eq(proposals.pageId, page.id), eq(proposals.id, proposalId)));
  if (!row) return null;
  const s = summary(row, reader);
  const changes = (await changesOf(db, [row.id])).get(row.id) ?? [];
  const current = await latestVersion(db, page.id);
  const waiting = changes.filter((c) => !c.decision);
  let conflicts = new Map<number, Conflict>();
  // Only a proposal still open, whose base the page has moved on from, can conflict.
  if (s.status === "open" && waiting.length && row.markdown !== null && current && current.number !== s.baseVersion) {
    const base = await versionText(db, page.id, s.baseVersion);
    if (base !== null) {
      const diffed = changesBetween(base, row.markdown);
      const computed = new Map(diffed.changes.map((c) => [c.hash, c.number]));
      // Changes of this suggestion already accepted are on the page: they do not make the others conflict.
      const settled = changes.filter((c) => c.decision === "accepted").map((c) => computed.get(c.hash)).filter((n): n is number => n !== undefined);
      const found = conflictsOf(diffed, current.markdown ?? "", waiting.map((c) => computed.get(c.hash)).filter((n): n is number => n !== undefined), settled);
      const back = new Map(waiting.map((c) => [computed.get(c.hash), c.number]));
      conflicts = new Map([...found].map(([n, c]) => [back.get(n)!, c]));
    }
  }
  const withheld = (c: ProposalChange) => (s.withheld ? { ...c, baseMarkdown: null, proposedMarkdown: null } : c);
  const threads = await reviewThreadsOf(db, reader, { id: row.id, pageId: page.id });
  const collaboration = (await spaceCollaboration(db, page.space.id)) ?? COLLABORATION_DEFAULTS;
  return {
    page,
    proposal: {
      ...s,
      markdown: s.withheld ? null : row.markdown,
      changes: changes.map((c) => ({ ...withheld(c), conflict: s.withheld ? null : (conflicts.get(c.number) ?? null), threads: threads.byChange.get(c.number) ?? [] })),
    },
    currentVersion: current?.number ?? null,
    conflicts: conflicts.size,
    canReview: page.space.right !== "read" && page.space.kind !== "mirrored" && reader.kind !== "agent",
    isProposer: s.proposer.id === reader.id,
    threads: threads.whole,
    canComment: allowedFrom(collaboration.commentsFrom, page.space.right),
  };
}

/** What waits on a page, for its bar: how many proposals, who made them, and whether this reader reviews them. Null for none. */
export async function waitingOn(db: DbOrTx, reader: ProposalReader, pageId: string): Promise<Waiting | null> {
  const page = await pageFor(db, reader, pageId);
  const list = page && (await proposalsOf(db, reader, pageId, { status: "waiting" }));
  if (!page || !list?.length) return null;
  return { count: list.length, proposers: [...new Set(list.map((p) => p.proposer.name))], only: list.length === 1 ? list[0]!.id : null, canReview: page.space.right !== "read" };
}

export interface Waiting {
  count: number;
  proposers: string[];
  /** The one proposal, when there is only one: the bar opens it directly. */
  only: string | null;
  canReview: boolean;
}
