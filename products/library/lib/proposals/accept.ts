/**
 * Reviewing a proposal (design §6.7): a page's editor accepts or rejects its changes,
 * one at a time or all together, and the accepted ones become one version through the write path.
 *
 * Under the page lock, before anything is applied:
 * - the reviewer's edit right is decided again (`pageAccess`, the space's row held), so a right lost
 *   between looking and accepting refuses; an AI never reviews;
 * - each decision names the hash of the change the reviewer was shown, and a change revised since is
 *   refused (`revised`: "look again");
 * - the accepted changes are applied to the page as it is now (lib/proposals/changes.ts `applyAccepted`):
 *   the base with them while the base is current, else merged three ways with the page's own edits since,
 *   where a change that conflicts needs its decision (take the suggestion, keep the page's, or the
 *   reviewer's own text) or nothing is applied.
 *
 * The result is one version on channel `proposal` with the reviewer and the proposer as its authors, written
 * by `applyWrite` as any outside write: it merges into a live session, and a page in clash refuses it as
 * retryable. The version carries no MCP session: an accepted AI proposal is a person's act, and the session
 * stays on the proposal. A decision made again is answered as it was (`replayed`) and applies nothing twice.
 * Once every change is decided the proposal is closed (`accepted`, `partly-accepted` or `rejected`) and its
 * proposer, if a person, is told (`proposal.decided`).
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { pages, proposalChanges, proposals, users, type ChangeDecision, type ChangeResolution, type ProposalStatus } from "@/lib/db/schema";
import { outsideSourceOfAccepted } from "@/lib/brain/outside";
import { mirroredRefusal } from "@/lib/mirror/source";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { pageAccess, type Actor } from "@/lib/write/access";
import { markUntrusted } from "@/lib/write/untrusted";
import { blocksOf, sameBlocks } from "@/lib/write/merge";
import { latestVersion, versionText } from "@/lib/write/versions";
import { applyWrite, type WriteRefused } from "@/lib/write/write";
import { mayReview, REVIEW_FORBIDDEN } from "./access";
import { applyAccepted, changesBetween, type Conflict } from "./changes";
import { notifyProposals } from "./live";

/** One change decided, by the hash of what the reviewer was shown. */
export interface Decision {
  number: number;
  hash: string;
  decision: "accept" | "reject";
  /**
   * For a change that conflicts with the page's edits since its base: `suggestion` (take it), `edit` (the
   * reviewer's `markdown` in place of the passage) with `accept`, or `page` (keep the page's) with `reject`.
   */
  resolution?: ChangeResolution;
  markdown?: string;
}

export type Decided = { ok: true; proposalId: string; status: ProposalStatus; version: number | null; replayed: boolean };

export type DecideRefused =
  | { ok: false; reason: "not-found" | "forbidden" | "mirrored" | "closed" | "invalid"; message: string }
  | { ok: false; reason: "revised"; changes: number[]; message: string }
  | { ok: false; reason: "conflict"; conflicts: Conflict[]; message: string }
  | WriteRefused;

const NOT_FOUND = { ok: false, reason: "not-found", message: "There is no suggestion with that id that you can open." } as const;

/** A proposal's status once its changes are decided as they are. */
export function statusOf(decisions: ReadonlyArray<ChangeDecision | null>): ProposalStatus {
  if (decisions.length === 0 || decisions.some((d) => d === null)) return "open";
  const accepted = decisions.filter((d) => d === "accepted").length;
  return accepted === decisions.length ? "accepted" : accepted === 0 ? "rejected" : "partly-accepted";
}

const stored = (d: Decision): ChangeDecision => (d.decision === "accept" ? "accepted" : "rejected");

/**
 * Decides some of a proposal's changes, applying the accepted ones as one version. `all` rejects every
 * change still waiting (rejecting the whole), with no hashes: what is turned down is never applied.
 */
export async function decideChanges(
  input: { actor: Actor; organisationId: string; proposalId: string; decisions: Decision[] } | { actor: Actor; organisationId: string; proposalId: string; all: "reject" },
  db: Db = getDb(),
): Promise<Decided | DecideRefused> {
  const [row] = await db.select({ pageId: proposals.pageId }).from(proposals).where(and(eq(proposals.organisationId, input.organisationId), eq(proposals.id, input.proposalId)));
  if (!row) return NOT_FOUND;
  const at = { organisationId: input.organisationId, actor: input.actor, pageId: row.pageId };
  if (!(await pageAccess(db, at))) return NOT_FOUND;

  return withPageLock(db, row.pageId, async (tx, state): Promise<Decided | DecideRefused> => {
    const access = await pageAccess(tx, at, { lock: true });
    if (!access) return NOT_FOUND;
    if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
    if (!mayReview(access)) return { ok: false, reason: "forbidden", message: REVIEW_FORBIDDEN };
    const [proposal] = await tx.select().from(proposals).where(and(eq(proposals.id, input.proposalId), eq(proposals.pageId, row.pageId))).for("update");
    if (!proposal) return NOT_FOUND;
    const changes = await tx.select().from(proposalChanges).where(eq(proposalChanges.proposalId, proposal.id));
    const byNumber = new Map(changes.map((c) => [c.number, c]));

    const decisions: Decision[] =
      "all" in input ? changes.filter((c) => !c.decision).map((c) => ({ number: c.number, hash: c.hash, decision: "reject" as const })) : input.decisions;
    if (decisions.length === 0 && !("all" in input)) return { ok: false, reason: "invalid", message: "Choose a change to accept or reject." };
    const revised = decisions.filter((d) => byNumber.get(d.number)?.hash !== d.hash).map((d) => d.number);
    if (revised.length) return { ok: false, reason: "revised", changes: revised, message: "This change was revised after you looked at it. Look at it again, then decide." };
    for (const d of decisions) {
      const decided = byNumber.get(d.number)!.decision;
      if (decided && decided !== stored(d)) return { ok: false, reason: "closed", message: `That change was already ${decided === "accepted" ? "accepted" : "turned down"}.` };
      if (d.resolution === "edit" && (d.decision !== "accept" || typeof d.markdown !== "string")) return { ok: false, reason: "invalid", message: "Write the passage as it should read." };
      if (d.resolution === "page" && d.decision !== "reject") return { ok: false, reason: "invalid", message: "Keeping the page's text turns the change down." };
    }
    const fresh = decisions.filter((d) => !byNumber.get(d.number)!.decision);
    // Decided already, exactly so: the answer it had.
    if (fresh.length === 0) return { ok: true, proposalId: proposal.id, status: proposal.status, version: proposal.decidedVersion, replayed: true };
    if (proposal.status !== "open" || proposal.markdown === null) {
      return { ok: false, reason: "closed", message: "This suggestion is no longer open: it was reviewed, withdrawn, or left behind by a move." };
    }

    let version: number | null = null;
    const accepting = fresh.filter((d) => d.decision === "accept");
    if (accepting.length) {
      const base = await versionText(tx, row.pageId, proposal.baseVersion);
      const current = await latestVersion(tx, row.pageId);
      if (base === null || !current) return { ok: false, reason: "closed", message: "The version this suggestion was made on is no longer here." };
      // The changes as the proposal's text makes them now, matched to the stored ones by hash.
      const diffed = changesBetween(base, proposal.markdown);
      const computed = new Map(diffed.changes.map((c) => [c.hash, c.number]));
      const lost = accepting.filter((d) => !computed.has(d.hash)).map((d) => d.number);
      if (lost.length) return { ok: false, reason: "revised", changes: lost, message: "This change was revised after you looked at it. Look at it again, then decide." };
      const storedByHash = new Map(changes.map((c) => [c.hash, c.number]));
      const toStored = new Map(diffed.changes.map((c) => [c.number, storedByHash.get(c.hash) ?? c.number]));
      const applied = applyAccepted(
        diffed,
        current.markdown ?? "",
        accepting.map((d) => ({ number: computed.get(d.hash)!, resolution: d.resolution === "suggestion" || d.resolution === "edit" ? d.resolution : undefined, markdown: d.markdown })),
        // Changes of this suggestion accepted earlier are already on the page: they do not make these conflict.
        changes.filter((c) => c.decision === "accepted").map((c) => computed.get(c.hash)).filter((n): n is number => n !== undefined),
      );
      if (!applied.ok) {
        return {
          ok: false,
          reason: "conflict",
          conflicts: applied.conflicts.map((c) => ({ ...c, changes: c.changes.map((n) => toStored.get(n) ?? n) })),
          message: "The page has changed this passage since the suggestion was made. Choose which text to keep before accepting it.",
        };
      }
      // The page already says it (it took the same edit): decided, with nothing to write.
      if (!sameBlocks(blocksOf(applied.markdown), blocksOf(current.markdown ?? ""))) {
        const key = createHash("sha256").update(JSON.stringify(accepting.map((d) => [d.number, d.hash, d.resolution ?? null, d.markdown ?? null]))).digest("hex").slice(0, 40);
        const written = await applyWrite(tx, state, {
          actor: input.actor,
          organisationId: input.organisationId,
          pageId: row.pageId,
          baseVersion: current.number,
          markdown: applied.markdown,
          channel: "proposal",
          coAuthorIds: [proposal.proposerId],
          note: proposal.note,
          idempotencyKey: `proposal:${proposal.id}:${key}`,
        });
        if (!written.ok) return written;
        version = written.version;
        // The brain's proposal on a page that holds words written outside the organisation (a call's page, a briefing
        // citing one, its overview) is marked as outside text, as every version the brain writes there is
        // (lib/brain/outside.ts). The brain's by its proposer and session, whichever agent it acted as when it proposed.
        const [page] = await tx.select({ key: pages.key }).from(pages).where(eq(pages.id, row.pageId));
        const source = await outsideSourceOfAccepted(tx, { organisationId: input.organisationId, key: page?.key ?? null, markdown: applied.markdown, proposerId: proposal.proposerId, mcpSessionId: proposal.mcpSessionId });
        if (source) await markUntrusted(tx, { organisationId: input.organisationId, pageId: row.pageId, version }, source);
      }
    }

    for (const d of fresh) {
      await tx
        .update(proposalChanges)
        .set({
          decision: stored(d),
          resolution: d.resolution ?? null,
          decidedBy: input.actor.id,
          decidedAt: sql`now()`,
          appliedVersion: d.decision === "accept" ? version : null,
        })
        .where(and(eq(proposalChanges.proposalId, proposal.id), eq(proposalChanges.number, d.number)));
    }
    const now = new Map(fresh.map((d) => [d.number, stored(d)]));
    const status = statusOf(changes.map((c) => now.get(c.number) ?? c.decision));
    await tx
      .update(proposals)
      .set({
        status,
        updatedAt: sql`now()`,
        ...(version !== null ? { decidedVersion: version } : {}),
        ...(status !== "open" ? { decidedBy: input.actor.id, decidedAt: sql`now()` } : {}),
      })
      .where(eq(proposals.id, proposal.id));
    await notifyProposals(tx, row.pageId);
    if (status !== "open") await tellProposer(tx, { organisationId: input.organisationId, proposalId: proposal.id, proposerId: proposal.proposerId, reviewerId: input.actor.id });
    return { ok: true, proposalId: proposal.id, status, version: version ?? proposal.decidedVersion, replayed: false };
  });
}

/** WS7's names for the two halves of a review. */
export const acceptChanges = decideChanges;
export const rejectProposal = (input: { actor: Actor; organisationId: string; proposalId: string }, db: Db = getDb()) => decideChanges({ ...input, all: "reject" }, db);

/** A closed proposal's proposer is told, if a person and not the one who closed it. */
async function tellProposer(tx: Tx, p: { organisationId: string; proposalId: string; proposerId: string; reviewerId: string }): Promise<void> {
  if (p.proposerId === p.reviewerId) return;
  const [proposer] = await tx.select({ kind: users.kind }).from(users).where(and(eq(users.organisationId, p.organisationId), eq(users.id, p.proposerId)));
  if (proposer?.kind !== "person") return;
  await enqueueDelivery(tx, "library.deliver.notice.proposal", { organisationId: p.organisationId, proposalId: p.proposalId, event: "decided" }, { idempotencyKey: `proposal.decided:${p.proposalId}` });
}
