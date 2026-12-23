import { eq, sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { campaigns, type RecipientState, type SkipReason } from "@/lib/db/schema";

export interface Counts {
  total: number;
  queued: number;
  sending: number;
  sent: number;
  delivered: number;
  bounced: number;
  complained: number;
  skipped: number;
  failed: number;
  handed: number;
  hardBounces: number;
  skippedBy: Partial<Record<SkipReason, number>>;
}

export const EMPTY_COUNTS: Counts = {
  total: 0,
  queued: 0,
  sending: 0,
  sent: 0,
  delivered: 0,
  bounced: 0,
  complained: 0,
  skipped: 0,
  failed: 0,
  handed: 0,
  hardBounces: 0,
  skippedBy: {},
};

export const countsOf = (stored: Partial<Counts> | null | undefined): Counts => ({ ...EMPTY_COUNTS, ...(stored ?? {}), skippedBy: { ...(stored?.skippedBy ?? {}) } });

export async function readCounts(dbx: DbOrTx, campaignId: string): Promise<Counts> {
  const rows = (await dbx.execute(sql`
    SELECT state, skip_reason, bounce, count(*)::int AS n
    FROM campaign_recipients WHERE campaign_id = ${campaignId}
    GROUP BY state, skip_reason, bounce`)) as unknown as Array<{ state: RecipientState; skip_reason: SkipReason | null; bounce: "hard" | "soft" | null; n: number }>;
  const out: Counts = { ...EMPTY_COUNTS, skippedBy: {} };
  for (const r of rows) {
    out.total += r.n;
    out[r.state] += r.n;
    if (r.state === "skipped" && r.skip_reason) out.skippedBy[r.skip_reason] = (out.skippedBy[r.skip_reason] ?? 0) + r.n;
    if (r.state === "bounced" && r.bounce === "hard") out.hardBounces += r.n;
  }
  out.handed = out.sent + out.delivered + out.bounced + out.complained;
  return out;
}

export async function refreshCounts(dbx: DbOrTx, campaignId: string): Promise<Counts> {
  const counts = await readCounts(dbx, campaignId);
  await dbx.update(campaigns).set({ counts }).where(eq(campaigns.id, campaignId));
  return counts;
}

/** What the self-pause reads: of the messages handed over since `from`, how many bounced hard and how many complained. */
export async function watchedRates(dbx: DbOrTx, campaignId: string, from: Date): Promise<{ handed: number; hardBounces: number; complaints: number }> {
  return watchedRatesWhere(dbx, sql`campaign_id = ${campaignId}`, from);
}

export async function watchedRatesWhere(dbx: DbOrTx, where: SQL, from: Date): Promise<{ handed: number; hardBounces: number; complaints: number }> {
  const [row] = (await dbx.execute(sql`
    SELECT count(*) FILTER (WHERE state IN ('sent', 'delivered', 'bounced', 'complained'))::int AS handed,
           count(*) FILTER (WHERE state = 'bounced' AND bounce = 'hard')::int AS hard,
           count(*) FILTER (WHERE state = 'complained')::int AS complaints
    FROM campaign_recipients
    WHERE ${where} AND sent_at >= ${from.toISOString()}`)) as unknown as Array<{ handed: number; hard: number; complaints: number }>;
  return { handed: row?.handed ?? 0, hardBounces: row?.hard ?? 0, complaints: row?.complaints ?? 0 };
}
