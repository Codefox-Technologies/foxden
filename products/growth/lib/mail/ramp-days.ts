import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { SendingLimits } from "@/lib/campaigns/limits";
import { isBadDay, type DomainDayStats, type RampDay } from "./ramp";

/**
 * A sending domain's days, read from the campaign recipients counted against it (`allowance_domain_id`): how many
 * went, bounced hard and were marked as spam. A row given back is no longer the domain's, so only what was handed
 * over counts. The day is that of `coalesce(sent_at, first_attempt_at, queued_at)`, the expression
 * `campaign_recipients_report_at_idx` indexes: keep the two the same, or the read walks the whole table.
 */
export interface DomainDay extends DomainDayStats {
  /** The UTC day it went, `YYYY-MM-DD`. */
  day: string;
}

/** Up to (not including) `to`, oldest first; a day nothing went is left out. */
export async function domainDays(dbx: DbOrTx, domainId: string, from: string, to: string): Promise<DomainDay[]> {
  if (from >= to) return [];
  const at = sql`coalesce(sent_at, first_attempt_at, queued_at)`;
  const rows = (await dbx.execute(sql`
    SELECT to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
           count(*) FILTER (WHERE state IN ('sent', 'delivered', 'bounced', 'complained'))::int AS handed,
           count(*) FILTER (WHERE state = 'bounced' AND bounce = 'hard')::int AS hard,
           count(*) FILTER (WHERE state = 'complained')::int AS complaints
    FROM campaign_recipients
    WHERE ${at} >= ${`${from}T00:00:00Z`}::timestamptz AND ${at} < ${`${to}T00:00:00Z`}::timestamptz AND allowance_domain_id = ${domainId}
    GROUP BY 1
    HAVING count(*) FILTER (WHERE state IN ('sent', 'delivered', 'bounced', 'complained')) > 0
    ORDER BY 1`)) as unknown as Array<{ day: string; handed: number; hard: number; complaints: number }>;
  return rows.map((r) => ({ day: r.day, handed: r.handed, hardBounces: r.hard, complaints: r.complaints }));
}

/** Up to (not including) `to`. */
export async function rampDaysOf(dbx: DbOrTx, domainId: string, from: string, to: string, limits: Pick<SendingLimits, "bounceBp" | "complaintBp">): Promise<RampDay[]> {
  return (await domainDays(dbx, domainId, from, to)).map((d) => ({ day: d.day, bad: isBadDay(d, limits) }));
}
