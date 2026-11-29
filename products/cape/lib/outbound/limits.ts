import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";

/**
 * Full review I2: a client's outbound limits, per client and adjustable in Settings → Calling (`outbound_limits`,
 * migration 0076; no row = the defaults). The admission's bounds (rule 10), the cost ledger's client caps and an outside
 * transfer's bound all read them here.
 *
 * **Confirmed by the founder** (the review's I2), as first chosen so a power team is not throttled at once (the old fixed 2 live calls, 100 dials and USD 25 a day paused a three-agent team):
 *  - live outbound calls at once: as many as agents are signed in (`liveCalls: null`) — each agent is on at most one call,
 *    so this only binds when an admin sets a number;
 *  - 1,000 dials a client in a rolling 24 h;
 *  - USD 50 a client a UTC day (the ledger's client `spend` cap).
 * The provider account's own daily limit and the profile's live legs (`lib/executor/reservations.ts`) are the phone
 * provider's, not a client's, and still bind on top of these.
 */
export interface OutboundLimits { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }
/** The defaults, confirmed by the founder (review I2); see the header. */
export const DEFAULT_OUTBOUND_LIMITS: OutboundLimits = { liveCalls: null, dialsPerDay: 1000, budgetUsdPerDay: 50 };
/** What an admin may set (0076 checks the same). */
export const LIMIT_RANGES = { liveCalls: { min: 1, max: 500 }, dialsPerDay: { min: 1, max: 100_000 }, budgetUsdPerDay: { min: 1, max: 10_000 } } as const;
/**
 * Robust sweep (migration 0081): the longest an outbound call may last — the provider's time limit on the
 * customer's leg, and the length every outbound reservation prices (RSV-5). A tenant's setting in Settings → Calling.
 *
 * Default 60 minutes: outbound service and sales calls run minutes, not hours, so an hour is rarely reached and the agent
 * is warned five minutes before it; and it halves what the old fixed 2 h set aside per call, so a client's default USD 50
 * budget can carry several calls at once even to a dear destination. Up to 240: the most either provider takes (Telnyx's
 * TimeLimit refuses more than 14 400 s; Twilio's default limit is 4 h). At least 5: below that the warning would be the call.
 */
export const CALL_LENGTH = { defaultMinutes: 60, min: 5, max: 240 } as const;
/** An attempt dialled before 0081 had the fixed 2 h limit (D11). */
export const LEGACY_MAX_CALL_SECONDS = 2 * 60 * 60;

/**
 * Outbound and outside-transfer legs of a client together (plan 03 §3 layer a): one more than its live outbound calls, and
 * never fewer than the three an outside transfer has always had (`EXTERNAL_CONCURRENT_LEGS_PER_CLIENT`).
 */
export const ORIGINATION_FLOOR = 3;
export const originationsCap = (liveCalls: number) => Math.max(ORIGINATION_FLOOR, liveCalls + 1);

/** A client's limits as set (no row: the defaults), and whether an admin set them. */
export async function readLimits(q: DbOrTx, clientId: string): Promise<OutboundLimits & { set: boolean }> {
  const [row] = await q.execute<{ live_calls: number | null; dials_per_day: number; budget_usd_per_day: number }>(sql`SELECT live_calls, dials_per_day,
    budget_usd_per_day::float8 AS budget_usd_per_day FROM outbound_limits WHERE client_id = ${clientId}`);
  return row ? { liveCalls: row.live_calls === null ? null : Number(row.live_calls), dialsPerDay: Number(row.dials_per_day),
    budgetUsdPerDay: Number(row.budget_usd_per_day), set: true } : { ...DEFAULT_OUTBOUND_LIMITS, set: false };
}

/** A client's outbound and outside-transfer legs together, by its limits now (`originationsCap`). */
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
