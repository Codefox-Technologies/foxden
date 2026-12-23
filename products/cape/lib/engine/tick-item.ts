import { sql } from "drizzle-orm";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";

const AUTHORITY = new Set(["engine_lease_lost", "executor_lease_lost", "executor_self_fenced", "executor_inventory_required", "lease_renewal_unconfigured"]);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const reasonOf = (error: unknown) => (error instanceof Error && error.cause instanceof Error ? error.cause.message : messageOf(error)).slice(0, 200);

/** This process no longer holds a lease, or its executor gate is closed. Nothing else stops the worker. */
function authorityLost(error: unknown): boolean {
  return AUTHORITY.has(messageOf(error)) || (error instanceof Error && AUTHORITY.has(messageOf(error.cause)));
}

const TICK_ITEM_REALERT_SECONDS = 300;
const TICK_ITEM_STRANDED_SECONDS = 60;
const LOG_EVERY_MS = 60_000;
const lastLogged = new Map<string, number>();

/**
 * One item whose decision throws is skipped for this tick (its transaction rolled back) and retried on the next, so
 * it cannot stop the worker. Lost authority still throws. A skipped item is never silent: it raises an alert on its
 * first failure, again every `TICK_ITEM_REALERT_SECONDS`, and at once when its reason changes; a live call's item
 * failing for long pages `caller_stranded` once. Returns whether the work succeeded, so an ordered stream can hold
 * back what follows a failure.
 */
export async function tickItem(owner: EngineLease, sweep: string, itemId: string, work: () => Promise<unknown>): Promise<boolean> {
  const key = `${sweep}/${itemId}`;
  try {
    await work();
    lastLogged.delete(key);
    return true;
  } catch (error) {
    if (authorityLost(error)) throw error;
    const reason = reasonOf(error);
    let raised: Surfaced = { alerted: false, stranded: false };
    try { raised = await decide(owner, d => surface(d, sweep, itemId, reason)); }
    catch (alertError) { if (authorityLost(alertError)) throw alertError; }
    const now = Date.now();
    if (raised.alerted || raised.stranded || now - (lastLogged.get(key) ?? 0) >= LOG_EVERY_MS) {
      lastLogged.set(key, now);
      console.error(`Cape engine tick: ${sweep} ${itemId} failed; skipped, retried next tick: ${reason}${raised.stranded ? ", caller_stranded raised" : ""}`);
    }
    return false;
  }
}

type Surfaced = { alerted: boolean; stranded: boolean };

/** The call an item belongs to, by its id (ids are prefixed and unique across these tables); null for receipts and sessions. */
async function callOf(d: Decision, itemId: string) {
  const [row] = await d.tx.execute<{ interaction_id: string }>(sql`SELECT interaction_id FROM (
      SELECT interaction_id FROM transfers WHERE id = ${itemId}
      UNION ALL SELECT interaction_id FROM queue_visits WHERE id = ${itemId}
      UNION ALL SELECT interaction_id FROM commands WHERE id = ${itemId}
      UNION ALL SELECT interaction_id FROM operations WHERE id = ${itemId}
      UNION ALL SELECT interaction_id FROM observations WHERE id = ${itemId}
      UNION ALL SELECT interaction_id FROM hold_spans WHERE id = ${itemId}) x WHERE interaction_id IS NOT NULL LIMIT 1`);
  if (!row) return null;
  const [call] = await d.tx.execute<{ tenant_id: string; client_id: string; caller_on: boolean }>(sql`SELECT i.tenant_id, i.client_id,
      (i.state = 'live' AND EXISTS (SELECT 1 FROM legs l WHERE l.interaction_id = i.id AND l.role = 'customer' AND l.state <> 'ended')) AS caller_on
    FROM interactions i WHERE i.id = ${row.interaction_id}`);
  return call ? { scope: { tenantId: call.tenant_id, clientId: call.client_id, interactionId: row.interaction_id }, callerOn: call.caller_on === true } : null;
}

async function surface(d: Decision, sweep: string, itemId: string, reason: string): Promise<Surfaced> {
  const [prior] = await d.tx.execute<{ n: number; first_at: string | null; last_reason: string | null; due: boolean; stranded_due: boolean; paged: boolean }>(sql`
    WITH mine AS (SELECT log_position, recorded_at, payload FROM call_events WHERE type = 'alert.raised'
      AND payload->>'sweep' = ${sweep} AND payload->>'itemId' = ${itemId})
    SELECT (SELECT count(*) FROM mine WHERE payload->>'kind' = 'tick_item_failed')::int AS n,
      (SELECT min(recorded_at) FROM mine WHERE payload->>'kind' = 'tick_item_failed')::text AS first_at,
      (SELECT payload->>'reason' FROM mine WHERE payload->>'kind' = 'tick_item_failed' ORDER BY log_position DESC LIMIT 1) AS last_reason,
      COALESCE((SELECT max(recorded_at) FROM mine WHERE payload->>'kind' = 'tick_item_failed')
        + ${TICK_ITEM_REALERT_SECONDS} * interval '1 second' <= clock_timestamp(), true) AS due,
      COALESCE((SELECT min(recorded_at) FROM mine WHERE payload->>'kind' = 'tick_item_failed')
        + ${TICK_ITEM_STRANDED_SECONDS} * interval '1 second' <= clock_timestamp(), false) AS stranded_due,
      EXISTS (SELECT 1 FROM mine WHERE payload->>'kind' = 'caller_stranded') AS paged`);
  const call = await callOf(d, itemId);
  const scope = call?.scope;
  const alerted = prior.n === 0 || prior.due || prior.last_reason !== reason;
  if (alerted) await d.event("alert.raised", { kind: "tick_item_failed", sweep, itemId, reason, repeat: prior.n,
    ...(prior.first_at ? { failingSince: new Date(prior.first_at).toISOString() } : {}) }, scope);
  const stranded = !!call?.callerOn && prior.stranded_due && !prior.paged;
  if (stranded) await d.event("alert.raised", { kind: "caller_stranded", reason: "tick_item_failing", sweep, itemId, lastReason: reason,
    failingSince: new Date(prior.first_at!).toISOString() }, scope);
  return { alerted, stranded };
}
