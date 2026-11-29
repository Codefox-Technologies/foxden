/**
 * A call Arctic deleted, or stopped sharing with the organisation (B2): Library forgets its copy.
 *
 * - Every line Arctic wrote that first appeared in one of the brain's versions of the page (`brainLines`; `wroteAsBrain`:
 *   the agent named now, or an agent named before in one of the brain's runs; never found by its words) is purged from
 *   every version, proposal, comment and index entry (`purgeAsSystem`, reason `source-deleted`), whatever the switches
 *   say: retention follows Arctic, and a deletion is never switched off. A person's line that a later version of the
 *   brain's carried (a filing's merge, the brain's proposal a person accepted) is theirs, and stays; so does a line a
 *   person typed in a session cut under the agent's name beside their own (`brainLines` with the page's proposals).
 *   Every line of the brain's own last text for the page (`filed_markdown`, 0100) goes too, wherever it is held.
 * - A page nothing but the brain wrote (every version its own, lib/brain/whose.ts: accepting its proposal as it was is
 *   not a person's edit) is moved to the trash. A page a person added to keeps their lines, without Arctic's.
 * - The brain's suggestions still waiting on the page are withdrawn, with their text.
 * - A proposed page still waiting for a person is withdrawn, which drops its text (0060).
 * - Each line of a briefing in the same space that cites its page is purged from the versions that hold it (H3,
 *   `purgeFromBriefings`), in the same run; every other line of the briefing stays as it is. So is each line of the
 *   space's overview page (H6, `purgeFromOverviews`), and a proposal the brain filed there that cites it is withdrawn.
 *
 * The call's row stays as `withdrawn`, holding nothing, so a late older push cannot bring it back.
 *
 * One call is filed or forgotten at a time (`withCallLock`, H3): a filing that raced a withdrawal records its page
 * before the forgetting runs, so the forgetting finds it.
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
 * Runs `fn` holding the call's lock (a transaction-scoped advisory lock on a connection of its own, while `fn` works
 * through the pool): filings and forgettings of one call never overlap. The delivery lane runs its jobs one at a time,
 * so a held connection never starves it. Never nest: `fn` calls `forgetCall` with `locked: true`.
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
