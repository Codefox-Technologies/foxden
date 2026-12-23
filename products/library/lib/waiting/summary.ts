/**
 * At most one summary per period, claimed in the transaction that writes the notice, whatever lanes run.
 * It follows the space's `review_asks`, unlike the list, which shows everything a person may accept. The
 * first look at a person, or the first since it was off, only records the period, so an upgrade sends
 * nothing at once.
 */
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { SPACE_RIGHTS, spaceRightIncludes } from "@codefox/shared/access";
import type { Db } from "@/lib/db/client";
import { users, waitingSummaries, type WaitingEvery } from "@/lib/db/schema";
import { togetherSettings } from "@/lib/config/env";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { addDays, localTime, zonedInstant } from "@/lib/notifications/digest";
import { notify } from "@/lib/notifications/notify";
import { noticeSettingsOf } from "@/lib/notifications/settings";
import { waitingFor, type WaitingKind } from "./read";
import { summaryTitle, WAITING_HREF } from "./words";

const SUMMARY_KIND = "waiting.summary" as const;
/** The most people the lane looks at in one run; the rest are looked at on the next. */
const SUMMARY_BATCH = 200;
const DAY_MS = 86_400_000;

function mondayOf(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

function waitingPeriod(now: Date, s: { every: Exclude<WaitingEvery, "off">; digestHour: number; timeZone: string }): { period: string; due: Date; next: Date } {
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

/** Starts from the spaces where something waits, so a quiet organisation costs two small index reads. */
async function candidates(db: Db, now: Date, organisationId?: string): Promise<Array<{ organisation_id: string; user_id: string }>> {
  const inOrg = (col: string) => (organisationId ? sql`AND ${sql.raw(col)} = ${organisationId}` : sql``);
  return (await db.execute(sql`
    WITH waiting AS (
      SELECT pg.space_id FROM proposals p JOIN pages pg ON pg.id = p.page_id
       WHERE p.status = 'open' ${inOrg("p.organisation_id")} AND pg.trashed_at IS NULL AND pg.kind = 'doc'
         AND EXISTS (SELECT 1 FROM proposal_changes c WHERE c.proposal_id = p.id AND c.decision IS NULL)
      UNION
      SELECT pp.space_id FROM page_proposals pp WHERE pp.status = 'open' ${inOrg("pp.organisation_id")}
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

/** `organisationId` keeps a test to its own organisation; the lane names none. */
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
    const { period, next } = waitingPeriod(now, { every: settings.waitingEvery, digestHour: togetherSettings().digestHour, timeZone: (await organisationDefaults(db, user.organisationId)).timeZone });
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
      const counts = { suggestion: 0, page: 0 } as Record<WaitingKind, number>;
      for (const s of w.spaces) for (const k of Object.keys(counts) as WaitingKind[]) counts[k] += s.counts[k];
      await notify(tx, [{ organisationId: user.organisationId, userId: user.id, kind: SUMMARY_KIND, title: summaryTitle(counts, w.total, w.atLeast), body: "Open Waiting for you to see what waits now, and accept or turn each down.", href: WAITING_HREF, groupKey: `${SUMMARY_KIND}:${period}` }]);
      await tx.update(waitingSummaries).set({ items: w.total, toldAt: now }).where(who);
      return 1;
    });
  }
  return told;
}
