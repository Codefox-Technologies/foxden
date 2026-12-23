/**
 * Forgets a call Arctic deleted, or stopped sharing, whatever the switches say: a deletion is never
 * switched off.
 * - Every line that first appeared in one of the brain's versions (`brainLines`, never found by its words)
 * is purged from every version, proposal, comment and index entry. A person's line stays, whichever later
 * version carried it.
 * - A page nothing but the brain wrote goes to the trash; one a person added to keeps their lines.
 * - The brain's waiting suggestions and proposed pages are withdrawn, with their text.
 * - Lines of a briefing or an overview that cite the page go too.
 * The call's row stays as `withdrawn`, holding nothing, so a late older push cannot bring it back. One
 * call is filed or forgotten at a time (`withCallLock`).
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { brainCallPages, pageProposals, pages, versions } from "@/lib/db/schema";
import { trashPage } from "@/lib/pages/write";
import { purgeAsSystem } from "@/lib/write/purge";
import { brainAgentIds, namedIdentity } from "../identity";
import { beginRun, finishRun, recordItem } from "../runs";
import { arcticUnits } from "./render";
import { brainsOwn, fromBrainProposals } from "../whose";
import { acceptedPage, brainLines, purgeFromBriefings, purgeFromOverviews, versionSessions, withdrawFromCallPage, type BrainHands } from "./scrub";

/**
 * A transaction-scoped advisory lock on a connection of its own, while `fn` works through the pool. The
 * delivery lane runs its jobs one at a time, so a held connection never starves it. Never nest: `fn` calls
 * `forgetCall` with `locked: true`.
 */
export async function withCallLock<T>(db: Db, organisationId: string, meetingId: string, fn: () => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`brain-call:${organisationId}:${meetingId}`}))`);
    return fn();
  });
}

export async function forgetCall(db: Db, organisationId: string, meetingId: string, emittedAt: string, opts: { withoutCompany?: boolean; spaces?: string[]; locked?: boolean } = {}): Promise<{ purged: number; trashed: number; withdrawn: number }> {
  if (!opts.locked) return withCallLock(db, organisationId, meetingId, () => forgetCall(db, organisationId, meetingId, emittedAt, { ...opts, locked: true }));
  const done = { purged: 0, trashed: 0, withdrawn: 0 };
  // `withoutCompany`: only its page in the space for calls with no company (a call no longer shared with the
  // organisation may stay in its company's space, never there). `spaces`: only its pages in those spaces (a phone call
  // whose other party Fennec now files under another client, ./file.ts).
  const which = and(
    eq(brainCallPages.organisationId, organisationId),
    eq(brainCallPages.meetingId, meetingId),
    opts.withoutCompany ? isNull(brainCallPages.companyId) : undefined,
    opts.spaces ? inArray(brainCallPages.spaceId, opts.spaces) : undefined,
  );
  const rows = await db.select().from(brainCallPages).where(which);
  if (!rows.length) return done;
  // The identity named now: the actor of the purge, whichever agent filed it. Its being switched off since changes nothing here.
  const identity = await namedIdentity(db, organisationId);
  if (!identity) return done;
  const run = await beginRun(db, { organisationId, capability: "listen", slot: `${meetingId}:forget:${emittedAt}${opts.withoutCompany ? ":no-company" : ""}${opts.spaces ? ":moved" : ""}`, actorId: identity.userId, cap: 10_000 });
  if (!run) return done;
  // Whose versions are the brain's: the agent named now, or one named before in a brain run, so a call filed before an
  // admin named another is forgotten too, and what that one wrote later for its own person is not.
  const brain: BrainHands = { actorId: identity.userId, ids: await brainAgentIds(db, organisationId) };
  try {
    for (const row of rows) {
      if (row.pageProposalId) {
        const withdrawn = await db
          .update(pageProposals)
          .set({ status: "withdrawn", markdown: null, decidedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(pageProposals.id, row.pageProposalId), eq(pageProposals.status, "open")))
          .returning({ id: pageProposals.id });
        done.withdrawn += withdrawn.length;
      }
      // A proposed page a person accepted became the page with the call's key: forget that one too.
      const pageId = row.pageId ?? (await acceptedPage(db, row.pageProposalId));
      if (!pageId) continue;
      const all = await db.select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, mcpSessionId: versions.mcpSessionId, channel: versions.channel }).from(versions).where(eq(versions.pageId, pageId));
      const sessions = await versionSessions(db, pageId, all);
      const from = await fromBrainProposals(db, pageId, brain);
      // Only lines that first appeared in a version of the brain's (`brainLines`): a person's line that a later version
      // of the brain's carried (a filing's merge, the brain's proposal a person accepted) stays theirs. And every line
      // of what the brain last filed there (0100), which a suggestion still waiting may hold and no version does.
      const units = [...new Set([...brainLines(all, sessions, brain, arcticUnits, from).keys(), ...arcticUnits(row.filedMarkdown ?? "")])];
      // Its title, read before the page goes: how a briefing cites it where it is not linked.
      const [titled] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId));
      for (const text of units) {
        const purged = await purgeAsSystem({ actorId: identity.userId, organisationId, pageId, text, versions: all.map((v) => v.number), reason: "source-deleted" });
        if (purged.ok) done.purged++;
      }
      if (units.length) await recordItem(db, run, { kind: "purge", spaceId: row.spaceId, pageId });
      done.purged += await purgeFromBriefings(db, run, brain, organisationId, [row.spaceId], { pageId, title: titled?.title ?? null }, "source-deleted");
      done.purged += await purgeFromOverviews(db, run, brain, organisationId, [row.spaceId], { pageId, title: titled?.title ?? null }, "source-deleted");
      done.withdrawn += await withdrawFromCallPage(db, run, brain, organisationId, { pageId, spaceId: row.spaceId });
      const onlyBrain = all.every((v) => brainsOwn(v, from, brain, sessions.get(v.number)));
      if (onlyBrain && identity.active) {
        try {
          await trashPage(db, { id: identity.userId, organisationId, role: "member", kind: "agent" }, pageId);
          await recordItem(db, run, { kind: "trash", spaceId: row.spaceId, pageId });
          done.trashed++;
        } catch {
          // The identity may no longer edit there (a space narrowed since): the page stays, its Arctic text purged.
        }
      }
    }
    await db.delete(brainCallPages).where(which);
    await finishRun(db, run, "done");
  } catch (err) {
    await finishRun(db, run, "failed", "error");
    throw err;
  }
  return done;
}
