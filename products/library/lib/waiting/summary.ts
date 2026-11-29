/**
 * The summary of what waits (H10): each person who has something
 * waiting for them to review (./read.ts) is told so, at most once a period, through `notify()` like any notice.
 *
 * - **How often** is the person's (`notice_settings.waiting_every`), else their organisation's
 *   (`notice_defaults.waiting_every`, an admin's), else weekly: `daily`, `weekly` (Mondays) or `off`. It comes at
 *   their digest hour in their time zone (./choices.ts). A period is a day, or a week from Monday, beginning at that
 *   hour; one summary per period at most, whatever lanes run (`waiting_summaries.period`, claimed in the transaction
 *   that writes the notice).
 * - **A notice like any other.** Its kind is `waiting.summary`, under the Suggestions topic (`proposal`), so each
 *   person's choice for suggestions decides it (their own, else their organisation's, else §9's: the inbox, and email
 *   in the digest): no new topic, so no choice an admin made for suggestions is bypassed. Email at once is a notice
 *   mail, in the digest a group of the digest, both written when they are sent (`liveSummary`, ./words.ts).
 * - **Only what they are asked to review.** A summary is pushed, so it follows the space's `review_asks`: a person is
 *   told only of what `reviewersOf` (a proposed page's `pageProposalReviewersOf`) would ask them to review
 *   (`waitingFor`'s `asked`). The list, which they open themselves, shows everything they may accept.
 * - **Nothing when nothing waits**, at telling and again at sending. The inbox entry names no space, no page and no
 *   number (it is kept for weeks); the list and the mail say what waits now.
 * - **An upgrade sends nothing at once**, nor does switching it back on. The first time the lane looks at a person, or
 *   the first since it was off, it records the period they are in and tells nothing: their first summary is at the start
 *   of their next period (the next day's hour, or next Monday's), as 0033 marked every waiting event done rather than
 *   announce it.
 * - **Bounded.** The lane looks only at people who hold the edit right in a space where something waits and whose
 *   next look is due (`next_at`), at most `SUMMARY_BATCH` a run; each costs a few reads and one grouped count.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { SPACE_RIGHTS, spaceRightIncludes } from "@codefox/shared/access";
import type { Db } from "@/lib/db/client";
import { users, waitingSummaries, type WaitingEvery } from "@/lib/db/schema";
import { noticeSettingsOf } from "@/lib/notifications/choices";
import { addDays, localTime, zonedInstant } from "@/lib/notifications/digest";
import { notify } from "@/lib/notifications/notify";
import { gardenerComment } from "./garden";
import { waitingFor } from "./read";
import { summaryNotice, waitingHref } from "./words";

export const SUMMARY_KIND = "waiting.summary" as const;
/** The most people the lane looks at in one run; the rest are looked at on the next. */
export const SUMMARY_BATCH = 200;
const DAY_MS = 86_400_000;

/** The Monday of a calendar date's week. */
export function mondayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

/**
 * The period `now` falls in, for a summary every day or every week at `digestHour` in `timeZone`: its local start date
 * (a day, or a Monday), the instant it began, and the instant the next one begins.
 */
export function waitingPeriod(now: Date, s: { every: Exclude<WaitingEvery, "off">; digestHour: number; timeZone: string }): { period: string; due: Date; next: Date } {
  const step = s.every === "weekly" ? 7 : 1;
  const today = localTime(now, s.timeZone).date;
  let period = s.every === "weekly" ? mondayOf(today) : today;
  let due = zonedInstant(period, s.digestHour, s.timeZone);
  if (now < due) {
    period = addDays(period, -step);
    due = zonedInstant(period, s.digestHour, s.timeZone);
  }
  return { period, due, next: zonedInstant(addDays(period, step), s.digestHour, s.timeZone) };
}

const EDIT_RIGHTS = SPACE_RIGHTS.filter((r) => spaceRightIncludes(r, "edit"));

/**
 * People whose next look is due and who may edit a space where something waits. It starts from the spaces where
 * something does (open proposals, `proposals_open_idx`; open proposed pages, `page_proposals_open_idx`; the gardener's
 * threads, `comments_gardener_idx` through `gardenerComment`), so a quiet organisation costs three small index reads.
 * Whether any of it is theirs to be asked about is `waitingFor`'s, per person.
 */
async function candidates(db: Db, now: Date, organisationId?: string): Promise<Array<{ organisation_id: string; user_id: string }>> {
  const inOrg = (col: string) => (organisationId ? sql`AND ${sql.raw(col)} = ${organisationId}` : sql``);
  return (await db.execute(sql`
    WITH waiting AS (
      SELECT pg.space_id FROM proposals p JOIN pages pg ON pg.id = p.page_id
       WHERE p.status = 'open' ${inOrg("p.organisation_id")} AND pg.trashed_at IS NULL AND pg.kind = 'doc'
         AND EXISTS (SELECT 1 FROM proposal_changes c WHERE c.proposal_id = p.id AND c.decision IS NULL)
      UNION
      SELECT pp.space_id FROM page_proposals pp WHERE pp.status = 'open' ${inOrg("pp.organisation_id")}
      UNION
      SELECT pg.space_id FROM comments k JOIN comment_threads t ON t.id = k.thread_id JOIN pages pg ON pg.id = t.page_id
       WHERE ${gardenerComment("k")} ${inOrg("k.organisation_id")} AND k.deleted_at IS NULL AND t.resolved_at IS NULL AND pg.trashed_at IS NULL
    )
    SELECT DISTINCT m.organisation_id, m.user_id
      FROM waiting ws
      JOIN space_members m ON m.space_id = ws.space_id
      JOIN users u ON u.organisation_id = m.organisation_id AND u.id = m.user_id AND u.kind = 'person' AND u.deactivated_at IS NULL
      JOIN spaces s ON s.organisation_id = m.organisation_id AND s.id = m.space_id AND s.kind <> 'mirrored' AND s.archived_at IS NULL AND s.deleted_at IS NULL
      LEFT JOIN waiting_summaries w ON w.organisation_id = m.organisation_id AND w.user_id = m.user_id
     WHERE m.space_right = ANY(${sql.param(EDIT_RIGHTS)}::text[]) AND (w.next_at IS NULL OR w.next_at <= ${now.toISOString()}::timestamptz)
     LIMIT ${SUMMARY_BATCH}`)) as unknown as Array<{ organisation_id: string; user_id: string }>;
}

/**
 * The periodic task (the notice lane, every 5 minutes): a summary for each person whose period has begun and who has
 * something waiting. Answers how many were told. `organisationId` keeps a test to its own organisation; the lane names none.
 */
export async function queueWaitingSummaries(db: Db, now = new Date(), opts: { organisationId?: string } = {}): Promise<number> {
  let told = 0;
  for (const c of await candidates(db, now, opts.organisationId)) {
    const who = and(eq(waitingSummaries.organisationId, c.organisation_id), eq(waitingSummaries.userId, c.user_id));
    const [user] = await db.select({ id: users.id, organisationId: users.organisationId, role: users.role }).from(users).where(and(eq(users.organisationId, c.organisation_id), eq(users.id, c.user_id)));
    if (!user) continue;
    const settings = await noticeSettingsOf(db, user);
    const [row] = await db.select().from(waitingSummaries).where(who);
    if (settings.waitingEvery === "off") {
      // Off: looked at again in a day (a change of their choice brings it forward, ./schedule.ts), and the period
      // forgotten, so switching it on again is a first look that tells nothing.
      const nextAt = new Date(now.getTime() + DAY_MS);
      await db.insert(waitingSummaries).values({ organisationId: user.organisationId, userId: user.id, nextAt }).onConflictDoUpdate({ target: [waitingSummaries.organisationId, waitingSummaries.userId], set: { nextAt, period: null, updatedAt: now } });
      continue;
    }
    const { period, due, next } = waitingPeriod(now, { every: settings.waitingEvery, digestHour: settings.digestHour, timeZone: settings.timeZone });
    if (!row || row.period === null) {
      // A first look, or the first since it was off: the period they are in is recorded and told nothing (an upgrade, a
      // person new to reviewing, or a whole organisation switching it on), so the first summary is at the next period.
      await db
        .insert(waitingSummaries)
        .values({ organisationId: user.organisationId, userId: user.id, period, nextAt: next })
        .onConflictDoUpdate({ target: [waitingSummaries.organisationId, waitingSummaries.userId], set: { period, nextAt: next, updatedAt: now }, where: isNull(waitingSummaries.period) });
      continue;
    }
    if (row.period === period) {
      await db.update(waitingSummaries).set({ nextAt: next, updatedAt: now }).where(who);
      continue;
    }
    told += await db.transaction(async (tx) => {
      const [claimed] = await tx
        .update(waitingSummaries)
        .set({ period, nextAt: next, updatedAt: now })
        .where(and(who, ne(waitingSummaries.period, period)))
        .returning({ userId: waitingSummaries.userId });
      if (!claimed) return 0;
      const w = await waitingFor(tx, user, { limit: 0, now, asked: true });
      if (!w.total) {
        await tx.update(waitingSummaries).set({ items: 0 }).where(who);
        return 0;
      }
      const words = summaryNotice();
      // Dated just before its period's hour, so the digest of that hour carries it (lib/notifications/digest.ts takes
      // what came before its time); a summary told long after its hour (the lane was off) is dated when it is told.
      const at = now.getTime() - due.getTime() < 6 * 3_600_000 ? new Date(due.getTime() - 1000) : now;
      await notify(tx, [{ organisationId: user.organisationId, userId: user.id, kind: SUMMARY_KIND, title: words.title, body: words.body, href: waitingHref(), context: "Waiting for you", dedupeKey: `${SUMMARY_KIND}:${period}`, at }]);
      await tx.update(waitingSummaries).set({ items: w.total, toldAt: now }).where(who);
      return 1;
    });
  }
  return told;
}
