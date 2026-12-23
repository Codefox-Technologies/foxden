import { sql } from "drizzle-orm";
import { monthFigure, type MonthFigures, type MonthRow, type MonthSpans } from "@codefox/shared/contracts/month.ts";
import type { Database } from "@/lib/db/client";

export async function conversationsMonth(db: Database, spans: MonthSpans): Promise<MonthFigures> {
  const [row] = (await db.execute(sql`
    select
      count(*) filter (where created_at >= ${spans.start}::timestamptz)::int as now,
      count(*) filter (where created_at >= ${spans.lastStart}::timestamptz and created_at < ${spans.lastSameDay}::timestamptz)::int as "sameDay",
      count(*) filter (where created_at >= ${spans.lastStart}::timestamptz and created_at < ${spans.start}::timestamptz)::int as whole,
      count(*) filter (where status <> 'resolved' and handled_by = 'people' and waiting_since is not null)::int as waiting
    from conversations`)) as unknown as Array<MonthRow & { waiting: number }>;
  return { conversations_opened: monthFigure([row!]), conversations_waiting: { now: { count: row!.waiting } } };
}
