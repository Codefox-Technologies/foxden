import { and, eq, isNotNull, isNull, lt, notExists, or, sql } from "drizzle-orm";
import type { Housekeeping } from "@/lib/ops/housekeeping";
import { enrolments, instanceSettings, outreachFennecTold, outreachMessages, prospectReasons } from "@/lib/db/schema";

/**
 * Clearing a reply's text keeps the row, so its direction, kind, label and time count on. Unset, the text is kept
 * with the contact.
 */
const DAY_MS = 86_400_000;

/** Keep it above `TIMELINE_LOOK_BACK_DAYS`: a row swept earlier would have its touch told twice. */
export const FENNEC_TOLD_KEEP_DAYS = 90;

export const outboundHousekeeping: readonly Housekeeping[] = [
  {
    name: "outbound.reply_text",
    run: async (db, now) => {
      const [settings] = await db.select({ days: instanceSettings.outreachReplyKeepDays }).from(instanceSettings).limit(1);
      if (!settings?.days) return 0;
      const before = new Date(now.getTime() - settings.days * DAY_MS);
      const cleared = await db
        .update(outreachMessages)
        .set({ text: null, draft: null })
        // Only what a person is done with: never a stop request still to judge, nor an answer waiting for its release.
        .where(
          and(
            eq(outreachMessages.direction, "in"),
            eq(outreachMessages.status, "done"),
            sql`${outreachMessages.draft} ->> 'state' IS DISTINCT FROM 'waiting'`,
            lt(outreachMessages.at, before),
            or(isNotNull(outreachMessages.text), isNotNull(outreachMessages.draft)),
          ),
        )
        .returning({ id: outreachMessages.id });
      return cleared.length;
    },
  },
  {
    name: "outbound.company_reasons",
    // No enrolment still names it.
    run: async (db, now) =>
      (
        await db
          .delete(prospectReasons)
          .where(and(isNull(prospectReasons.prospectId), lt(prospectReasons.expiresAt, now), notExists(db.select({ one: sql`1` }).from(enrolments).where(eq(enrolments.reasonId, prospectReasons.id)))))
          .returning({ id: prospectReasons.id })
      ).length,
  },
  {
    name: "outbound.fennec_told",
    run: async (db, now) =>
      (await db.delete(outreachFennecTold).where(lt(outreachFennecTold.toldAt, new Date(now.getTime() - FENNEC_TOLD_KEEP_DAYS * DAY_MS))).returning({ ref: outreachFennecTold.ref })).length,
  },
];
