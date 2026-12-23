import { sql } from "drizzle-orm";
import { monthFigure, type MonthFigures, type MonthRow, type MonthSpans } from "@codefox/shared/contracts/month.ts";
import type { DbOrTx } from "@/db/client";
import { isTestDeal } from "@/modules/test-records/service";

/** The whole company's, so only Admin may ask. Summed per currency; test records count in neither figure. */
export async function dealsMonth(db: DbOrTx, spans: MonthSpans): Promise<MonthFigures> {
  const thisMonth = sql`d.won_at >= ${spans.start}::timestamptz`;
  const sameDay = sql`d.won_at < ${spans.lastSameDay}::timestamptz`;
  const lastMonth = sql`d.won_at < ${spans.start}::timestamptz`;
  const [won, open] = await Promise.all([
    db.execute(sql`
      SELECT d.currency,
        count(*) FILTER (WHERE ${thisMonth})::int AS now,
        count(*) FILTER (WHERE ${sameDay})::int AS "sameDay",
        count(*) FILTER (WHERE ${lastMonth})::int AS whole,
        sum(d.value_centimes) FILTER (WHERE ${thisMonth})::text AS "nowValue",
        sum(d.value_centimes) FILTER (WHERE ${sameDay})::text AS "sameDayValue",
        sum(d.value_centimes) FILTER (WHERE ${lastMonth})::text AS "wholeValue"
      FROM deals d
      WHERE d.status = 'won' AND d.won_at >= ${spans.lastStart}::timestamptz AND NOT ${isTestDeal(sql`d.id`)}
      GROUP BY d.currency`),
    db.execute(sql`
      SELECT d.currency, count(*)::int AS now, 0 AS "sameDay", 0 AS whole, sum(d.value_centimes)::text AS "nowValue"
      FROM deals d WHERE d.status = 'open' AND NOT ${isTestDeal(sql`d.id`)}
      GROUP BY d.currency`),
  ]);
  return {
    deals_won: monthFigure(won as unknown as MonthRow[]),
    pipeline_open: { now: monthFigure(open as unknown as MonthRow[]).now },
  };
}
