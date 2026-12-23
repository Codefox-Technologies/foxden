import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * No row = the defaults. The provider account's own daily limit and the profile's live legs still bind on top of
 * these.
 */
export interface OutboundLimits { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }
export const DEFAULT_OUTBOUND_LIMITS: OutboundLimits = { liveCalls: null, dialsPerDay: 1000, budgetUsdPerDay: 50 };
/** The database checks the same ranges. */
export const LIMIT_RANGES = { liveCalls: { min: 1, max: 500 }, dialsPerDay: { min: 1, max: 100_000 }, budgetUsdPerDay: { min: 1, max: 10_000 } } as const;
/**
 * Also the length every outbound reservation prices, so a longer one sets aside more budget per call. Telnyx's
 * TimeLimit refuses more than 14 400 s. Under 5 minutes the five-minute warning would be the call.
 */
export const CALL_LENGTH = { defaultMinutes: 60, min: 5, max: 240 } as const;
/** An attempt dialled before limits were stored had this fixed limit. */
export const LEGACY_MAX_CALL_SECONDS = 2 * 60 * 60;

export const ORIGINATION_FLOOR = 3;
export const originationsCap = (liveCalls: number) => Math.max(ORIGINATION_FLOOR, liveCalls + 1);

export async function readLimits(q: DbOrTx, clientId: string): Promise<OutboundLimits & { set: boolean }> {
  const [row] = await q.execute<{ live_calls: number | null; dials_per_day: number; budget_usd_per_day: number }>(sql`SELECT live_calls, dials_per_day,
    budget_usd_per_day::float8 AS budget_usd_per_day FROM outbound_limits WHERE client_id = ${clientId}`);
  return row ? { liveCalls: row.live_calls === null ? null : Number(row.live_calls), dialsPerDay: Number(row.dials_per_day),
    budgetUsdPerDay: Number(row.budget_usd_per_day), set: true } : { ...DEFAULT_OUTBOUND_LIMITS, set: false };
}

export async function originationsOf(q: DbOrTx, clientId: string): Promise<number> {
  const [c] = await q.execute<{ tenant_id: string }>(sql`SELECT tenant_id FROM clients WHERE id = ${clientId}`);
  return c ? (await effectiveLimits(q, c.tenant_id, clientId)).originations : ORIGINATION_FLOOR;
}

/** The limits a decision applies now: `liveCalls` resolved (unset: the tenant's agents signed in, at least one). */
export async function effectiveLimits(q: DbOrTx, tenantId: string, clientId: string):
  Promise<{ liveCalls: number; originations: number; dialsPerDay: number; budgetUsdPerDay: number; agentsSignedIn: number }> {
  const limits = await readLimits(q, clientId);
  const [signed] = await q.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM agent_sessions WHERE tenant_id = ${tenantId} AND state = 'active'`);
  const agentsSignedIn = Number(signed.n);
  const liveCalls = limits.liveCalls ?? Math.max(1, agentsSignedIn);
  return { liveCalls, originations: originationsCap(liveCalls), dialsPerDay: limits.dialsPerDay, budgetUsdPerDay: limits.budgetUsdPerDay, agentsSignedIn };
}
