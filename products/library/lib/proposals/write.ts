/**
 * Making a proposal (design §6.7): a suggested change to a doc, held apart from the live
 * doc, with its own base version and its own text. Two ways in:
 *
 * - **An AI over MCP** (`proposeEdit`, WS7's `propose_edit`; and `save_page` where AI only proposes, through
 *   `writePage`'s `onProposalsOnly: "propose"`): a whole doc against the version it read, which must be the
 *   page's current version (a stale base is refused with the current one, as every write is). Kept once per
 *   idempotency key; never revised.
 * - **A person's suggest mode** (`startSuggesting`, `saveDraft`): entering cuts a version of the live session
 *   when one is needed (`pinnableVersion`, §6.3's fixed point) and opens the person's draft on it, one per
 *   person per page. Their typing is saved here as markdown, each save revising the draft's changes: a change
 *   whose hash is unchanged keeps its number, a decided one is never touched, and a new one is numbered after
 *   the rest. The live doc is never written.
 *
 * Every proposal is scanned for credentials (§16.4) and flagged, never refused; is limited to
 * `LIBRARY_OPEN_PROPOSALS_PER_PAGE` open ones per page (an empty draft does not count); and announces itself
 * to the collab service (`notifyProposals`) and, once, to its reviewers (`proposal.opened`, through the
 * notice lane). Each write runs under the page lock, after the space rights and its `suggestions_from`.
 */
import { createHash } from "node:crypto";
import { findCredentials } from "@codefox/shared/files/credentials.ts";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { env, togetherSettings } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { proposalChanges, proposals, type ProposalSource } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mirroredRefusal } from "@/lib/mirror/source";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { aiReadOnly, ARCHIVED_WORDS, askedTail, pageAccess, type Actor, type Asked, type PageAccess } from "@/lib/write/access";
import { maxDocBytes } from "@/lib/write/doc";
import { latestVersion, pinnableVersion, versionText } from "@/lib/write/versions";
import { suggestRefusal } from "./access";
import { changesBetween, type Change } from "./changes";
import { notifyProposals } from "./live";
import { gardenKeyRefusal } from "@/lib/waiting/garden";

export type ProposeRefused =
  | { ok: false; reason: "not-found" | "forbidden" | "mirrored" | "not-a-doc" | "no-change" | "too-large" | "too-many" | "closed" | "empty"; message: string }
  | { ok: false; reason: "invalid-idempotency-key" | "idempotency-key-reused"; message: string }
  | { ok: false; reason: "stale-base"; currentVersion: number | null; message: string };

export interface Proposed {
  ok: true;
  pageId: string;
  proposalId: string;
  baseVersion: number;
  /** Each change, numbered in the doc's order, with the hash a reviewer accepts it by. */
  changes: Array<{ number: number; hash: string }>;
  credentialFlagged: boolean;
  /** Where a person reviews it, on this install. */
  reviewPath: string;
  /** True when this answer is the proposal an earlier call with the same idempotency key filed. */
  replayed: boolean;
}

export interface ProposeInput {
  actor: Actor;
  organisationId: string;
  pageId: string;
  /** The version the proposal changes: the page's current version. */
  baseVersion: number;
  markdown: string;
  note?: string | null;
  /** 1 to 200 characters, unique per proposer: a retry sends the same one. */
  idempotencyKey: string;
  mcpSessionId?: string | null;
  /** What the request asked, hashed, when it is not this whole doc (`edit_page`: WriteInput's `requestHash`). */
  requestHash?: string;
  /** What the caller sent, where `markdown` is not it (`link_mentions`, H18): what the request hash reads. */
  asked?: Asked;
}

const NOT_FOUND = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." } as const;
const CLOSED = {
  ok: false,
  reason: "closed",
  message: "This suggestion is no longer open: it was reviewed or withdrawn. Suggest again to suggest more.",
} as const;

export const reviewPath = (pageId: string, proposalId: string) => `/p/${pageId}/proposals/${proposalId}`;

function tooLarge(markdown: string): ProposeRefused | null {
  return Buffer.byteLength(markdown) > maxDocBytes()
    ? { ok: false, reason: "too-large", message: `A doc holds at most ${env().LIBRARY_MAX_DOC_MB} MB of text, and so does a suggestion for one.` }
    : null;
}

/** Whether the actor may suggest on the page `access` found (null when they may), the space's setting included. */
async function refusal(tx: DbOrTx, access: PageAccess | null): Promise<ProposeRefused | null> {
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  if (access.archived) return { ok: false, reason: "forbidden", message: ARCHIVED_WORDS };
  if (access.page.kind !== "doc") return { ok: false, reason: "not-a-doc", message: "This page holds a file or an interactive page: suggestions change a doc's text." };
  const no = await suggestRefusal(tx, access);
  return no ? { ok: false, reason: "forbidden", message: no } : null;
}

/** Open proposals on the page with a change still waiting: what the per-page limit counts. */
async function openCount(tx: DbOrTx, pageId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(DISTINCT ${proposals.id})::int` })
    .from(proposals)
    .innerJoin(proposalChanges, and(eq(proposalChanges.proposalId, proposals.id), isNull(proposalChanges.decision)))
    .where(and(eq(proposals.pageId, pageId), eq(proposals.status, "open")));
  return row?.n ?? 0;
}

function tooMany(): ProposeRefused {
  const limit = togetherSettings().openProposalsPerPage;
  return { ok: false, reason: "too-many", message: `This page already has ${limit} suggestions waiting for review. Once some are reviewed, suggest again.` };
}

async function insertChanges(tx: Tx, organisationId: string, proposalId: string, changes: Array<Change & { stored: number }>): Promise<void> {
  if (changes.length === 0) return;
  await tx.insert(proposalChanges).values(
    changes.map((c) => ({
      organisationId,
      proposalId,
      number: c.stored,
      baseFrom: c.baseFrom,
      baseTo: c.baseTo,
      baseMarkdown: c.baseMarkdown,
      proposedMarkdown: c.proposedMarkdown,
      hash: c.hash,
      prints: [...c.prints],
      beforePrint: c.before,
      afterPrint: c.after,
      preview: c.preview,
    })),
  );
}

/** Tells the page's reviewers of a new proposal, once, through the notice lane (lib/notifications/fanout/proposal.ts). */
async function announce(tx: Tx, organisationId: string, proposalId: string): Promise<void> {
  await enqueueDelivery(tx, "library.deliver.notice.proposal", { organisationId, proposalId, event: "opened" }, { idempotencyKey: `proposal.opened:${proposalId}` });
}

async function insertProposal(
  tx: Tx,
  p: { organisationId: string; pageId: string; baseVersion: number; proposerId: string; source: ProposalSource; markdown: string; note?: string | null; mcpSessionId?: string | null; idempotencyKey?: string | null; requestHash?: string | null },
  changes: Change[],
): Promise<{ id: string; credentialFlagged: boolean }> {
  const id = newId("prp");
  const credentialFlagged = findCredentials(p.markdown).length > 0;
  await tx.insert(proposals).values({
    id,
    organisationId: p.organisationId,
    pageId: p.pageId,
    baseVersion: p.baseVersion,
    proposerId: p.proposerId,
    source: p.source,
    mcpSessionId: p.mcpSessionId ?? null,
    markdown: p.markdown,
    note: p.note?.trim().slice(0, 2000) || null,
    credentialFlagged,
    idempotencyKey: p.idempotencyKey ?? null,
    requestHash: p.requestHash ?? null,
  });
  await insertChanges(tx, p.organisationId, id, changes.map((c) => ({ ...c, stored: c.number })));
  await announce(tx, p.organisationId, id);
  await notifyProposals(tx, p.pageId);
  return { id, credentialFlagged };
}

function requestHash(input: ProposeInput): string {
  if (input.requestHash) return input.requestHash;
  return createHash("sha256")
    .update(JSON.stringify([input.pageId, input.baseVersion, input.asked?.markdown ?? input.markdown, input.note ?? null, input.mcpSessionId ?? null, ...askedTail(input.asked?.linkMentions)]))
    .digest("hex");
}

/** The proposal as filed: its changes by number and hash. */
async function answer(tx: DbOrTx, row: { id: string; pageId: string; baseVersion: number; credentialFlagged: boolean }, replayed: boolean): Promise<Proposed> {
  const changes = await tx.select({ number: proposalChanges.number, hash: proposalChanges.hash }).from(proposalChanges).where(eq(proposalChanges.proposalId, row.id)).orderBy(proposalChanges.baseFrom, proposalChanges.number);
  return { ok: true, pageId: row.pageId, proposalId: row.id, baseVersion: row.baseVersion, changes, credentialFlagged: row.credentialFlagged, reviewPath: reviewPath(row.pageId, row.id), replayed };
}

/**
 * An AI's whole doc as a proposal, for a caller already holding the page lock (`writePage` does, for
 * `save_page`). Its idempotency key answers a retry before anything else is checked.
 */
export async function proposeLocked(tx: Tx, input: ProposeInput): Promise<Proposed | ProposeRefused> {
  const { actor, organisationId, pageId } = input;
  if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200) {
    return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every proposal." };
  }
  const reserved = gardenKeyRefusal(input.idempotencyKey, input.mcpSessionId);
  if (reserved) return { ok: false, reason: "invalid-idempotency-key", message: reserved };
  const big = tooLarge(input.markdown);
  if (big) return big;
  const access = await pageAccess(tx, input, { lock: true });
  const no = await refusal(tx, access);
  if (no) return no;
  // 0049: where the space's type lets AI only read, an AI suggests nothing either.
  const readOnly = aiReadOnly(access!.space, actor.id);
  if (readOnly) return readOnly;

  const hash = requestHash(input);
  const [prior] = await tx
    .select()
    .from(proposals)
    .where(and(eq(proposals.organisationId, organisationId), eq(proposals.proposerId, actor.id), eq(proposals.idempotencyKey, input.idempotencyKey)));
  if (prior) {
    return prior.requestHash === hash
      ? answer(tx, prior, true)
      : { ok: false, reason: "idempotency-key-reused", message: "That idempotency key was already used for a different proposal. Send a new key with each new proposal, and the same key only to retry." };
  }

  const current = await latestVersion(tx, pageId);
  if (!current || current.number !== input.baseVersion) {
    return {
      ok: false,
      reason: "stale-base",
      currentVersion: current?.number ?? null,
      message: current ? `The page has moved on to version ${current.number}. Read that version and suggest your change against it.` : "The page has no version yet, so there is nothing to change.",
    };
  }
  const { changes } = changesBetween(current.markdown ?? "", input.markdown);
  if (changes.length === 0) return { ok: false, reason: "no-change", message: "That text says what the page already says: there is nothing to suggest." };
  if ((await openCount(tx, pageId)) >= togetherSettings().openProposalsPerPage) return tooMany();

  const made = await insertProposal(
    tx,
    { organisationId, pageId, baseVersion: current.number, proposerId: actor.id, source: "mcp", markdown: input.markdown, note: input.note, mcpSessionId: input.mcpSessionId, idempotencyKey: input.idempotencyKey, requestHash: hash },
    changes,
  );
  return { ok: true, pageId, proposalId: made.id, baseVersion: current.number, changes: changes.map((c) => ({ number: c.number, hash: c.hash })), credentialFlagged: made.credentialFlagged, reviewPath: reviewPath(pageId, made.id), replayed: false };
}

/** WS7's `propose_edit`: an AI's whole doc as a proposal on the page's current version, in any space where its caller may suggest. */
export async function proposeEdit(input: ProposeInput, db: Db = getDb()): Promise<Proposed | ProposeRefused> {
  // Before the lock, so a missing page takes none.
  if (!(await pageAccess(db, input))) return NOT_FOUND;
  return withPageLock(db, input.pageId, (tx) => proposeLocked(tx, input));
}

/** A person's draft: the open suggestion they make in the editor, if they have one on the page. */
async function draftOf(tx: DbOrTx, pageId: string, proposerId: string, lock = false) {
  const query = tx
    .select()
    .from(proposals)
    .where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, proposerId), eq(proposals.source, "suggest"), eq(proposals.status, "open")));
  const [row] = await (lock ? query.for("update") : query);
  return row ?? null;
}

export type Started = { ok: true; proposalId: string | null; baseVersion: number; markdown: string };

/**
 * Entering suggest mode: the person's open draft on the page, or a new one's starting point, the version
 * the live session is cut to now (only when it changed anything). Nothing is written but that version.
 */
export async function startSuggesting(input: { actor: Actor; organisationId: string; pageId: string }, db: Db = getDb()): Promise<Started | ProposeRefused> {
  const no = await refusal(db, await pageAccess(db, input));
  if (no) return no;
  const draft = await draftOf(db, input.pageId, input.actor.id);
  if (draft && draft.markdown !== null) return { ok: true, proposalId: draft.id, baseVersion: draft.baseVersion, markdown: draft.markdown };
  const base = await pinnableVersion(db, input.pageId, { authorIds: [] });
  const markdown = base === null ? null : await versionText(db, input.pageId, base);
  if (base === null || markdown === null) return { ok: false, reason: "empty", message: "This page has no version yet, so there is nothing to suggest a change to. Write it first." };
  return { ok: true, proposalId: null, baseVersion: base, markdown };
}

export type DraftSaved = { ok: true; proposalId: string | null; changes: number };

/**
 * A draft saved as the person types: made with its first change, revised on every save after. "Saved" only
 * after this commits. A draft that has gone (reviewed while they typed, or withdrawn) is answered `closed`.
 */
export async function saveDraft(
  input: { actor: Actor; organisationId: string; pageId: string; proposalId: string | null; baseVersion: number; markdown: string },
  db: Db = getDb(),
): Promise<DraftSaved | ProposeRefused> {
  const big = tooLarge(input.markdown);
  if (big) return big;
  if (!(await pageAccess(db, input))) return NOT_FOUND;
  return withPageLock(db, input.pageId, async (tx): Promise<DraftSaved | ProposeRefused> => {
    const no = await refusal(tx, await pageAccess(tx, input, { lock: true }));
    if (no) return no;
    const draft = await draftOf(tx, input.pageId, input.actor.id, true);
    if (input.proposalId ? draft?.id !== input.proposalId : draft && draft.baseVersion !== input.baseVersion) return CLOSED;
    const latest = await latestVersion(tx, input.pageId);
    const base = latest && input.baseVersion <= latest.number ? await versionText(tx, input.pageId, input.baseVersion) : null;
    if (base === null) return NOT_FOUND;
    const { changes } = changesBetween(base, input.markdown);

    if (!draft) {
      if (changes.length === 0) return { ok: true, proposalId: null, changes: 0 };
      if ((await openCount(tx, input.pageId)) >= togetherSettings().openProposalsPerPage) return tooMany();
      const made = await insertProposal(tx, { organisationId: input.organisationId, pageId: input.pageId, baseVersion: input.baseVersion, proposerId: input.actor.id, source: "suggest", markdown: input.markdown }, changes);
      return { ok: true, proposalId: made.id, changes: changes.length };
    }

    // A revision: decided changes stay as they were decided; an undecided one stays while its hash does.
    const stored = await tx.select({ number: proposalChanges.number, hash: proposalChanges.hash, decision: proposalChanges.decision }).from(proposalChanges).where(eq(proposalChanges.proposalId, draft.id));
    const fresh = new Set(changes.map((c) => c.hash));
    const gone = stored.filter((s) => !s.decision && !fresh.has(s.hash)).map((s) => s.number);
    if (gone.length) await tx.delete(proposalChanges).where(and(eq(proposalChanges.proposalId, draft.id), inArray(proposalChanges.number, gone)));
    const held = new Set(stored.filter((s) => !gone.includes(s.number)).map((s) => s.hash));
    let next = stored.reduce((n, s) => Math.max(n, s.number), 0);
    const added = changes.filter((c) => !held.has(c.hash)).map((c) => ({ ...c, stored: ++next }));
    await insertChanges(tx, input.organisationId, draft.id, added);
    await tx
      .update(proposals)
      .set({ markdown: input.markdown, credentialFlagged: findCredentials(input.markdown).length > 0, updatedAt: sql`now()` })
      .where(eq(proposals.id, draft.id));
    if (gone.length || added.length) await notifyProposals(tx, input.pageId);
    const waiting = stored.filter((s) => !s.decision && !gone.includes(s.number)).length + added.length;
    return { ok: true, proposalId: draft.id, changes: waiting };
  });
}

/**
 * Takes a suggestion back while it is open: its proposer, or (reverting the AI session that made it,
 * lib/ai-sessions/proposals.ts) someone who edits its page. Anyone else is answered as if it were not there. With
 * `dropText` its text and its changes' text go with it, as a forgetting drops them (H6: the brain's superseded overview
 * proposals, which would otherwise keep lines a forgotten call has to be found in). Refused in an archived space
 * (0094), in the archive's words: a suggestion there waits as it is until the space is restored, and its text is never
 * dropped from a space where nothing changes.
 */
export async function withdrawProposal(input: { actor: Actor; organisationId: string; proposalId: string; asReverter?: boolean; dropText?: boolean }, db: Db = getDb()): Promise<{ ok: true } | ProposeRefused> {
  const [row] = await db.select({ pageId: proposals.pageId, proposerId: proposals.proposerId }).from(proposals).where(and(eq(proposals.organisationId, input.organisationId), eq(proposals.id, input.proposalId)));
  if (!row) return NOT_FOUND;
  const at = { organisationId: input.organisationId, actor: input.actor, pageId: row.pageId };
  const may = (access: PageAccess | null) => !!access && (row.proposerId === input.actor.id || (!!input.asReverter && access.right !== "read"));
  const archived = { ok: false as const, reason: "forbidden" as const, message: ARCHIVED_WORDS };
  const before = await pageAccess(db, at);
  if (!may(before)) return NOT_FOUND;
  if (before!.archived) return archived;
  return withPageLock(db, row.pageId, async (tx) => {
    const access = await pageAccess(tx, at, { lock: true });
    if (!may(access)) return NOT_FOUND;
    if (access!.archived) return archived;
    const done = await tx
      .update(proposals)
      .set({ status: "withdrawn", decidedBy: input.actor.id, decidedAt: sql`now()`, updatedAt: sql`now()`, ...(input.dropText ? { markdown: null, textRemovedAt: sql`now()` } : {}) })
      .where(and(eq(proposals.id, input.proposalId), eq(proposals.status, "open")))
      .returning({ id: proposals.id });
    if (!done.length) return CLOSED;
    if (input.dropText) await tx.update(proposalChanges).set({ baseMarkdown: null, proposedMarkdown: null, preview: null }).where(eq(proposalChanges.proposalId, input.proposalId));
    await notifyProposals(tx, row.pageId);
    return { ok: true as const };
  });
}
