import { sql } from "drizzle-orm";
import { monthFigure, type MonthFigures, type MonthRow, type MonthSpans } from "@codefox/shared/contracts/month.ts";
import type { DbOrTx } from "@/lib/db/client";
import { FORM_LIMITS } from "./words";

/**
 * Each counts on the day it was confirmed, so last month's do not grow while this month's still wait. A sign-up is
 * confirmed within `confirmDays` of being made, which lets the read use the index on when it was made.
 */
export async function signUpsMonth(dbx: DbOrTx, spans: MonthSpans): Promise<MonthFigures> {
  const rows = (await dbx.execute(sql`
    SELECT
      count(*) FILTER (WHERE confirmed_at >= ${spans.start}::timestamptz)::int AS now,
      count(*) FILTER (WHERE confirmed_at < ${spans.lastSameDay}::timestamptz)::int AS "sameDay",
      count(*) FILTER (WHERE confirmed_at < ${spans.start}::timestamptz)::int AS whole
    FROM form_signups
    WHERE state = 'confirmed' AND confirmed_at >= ${spans.lastStart}::timestamptz
      AND created_at >= ${spans.lastStart}::timestamptz - make_interval(days => ${FORM_LIMITS.confirmDays})`)) as unknown as MonthRow[];
  return { sign_ups: monthFigure(rows) };
}
