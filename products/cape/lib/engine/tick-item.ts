import { sql } from "drizzle-orm";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";

const AUTHORITY = new Set(["engine_lease_lost", "executor_lease_lost", "executor_self_fenced", "executor_inventory_required", "lease_renewal_unconfigured"]);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
/** The database's own words where a query wrapper hides them ("Failed query: …" → its cause). */
const reasonOf = (error: unknown) => (error instanceof Error && error.cause instanceof Error ? error.cause.message : messageOf(error)).slice(0, 200);

/** Ruling 26's fail-stop: this process no longer holds a lease, or its executor gate is closed. Nothing else stops the worker. */
export function authorityLost(error: unknown): boolean {
  return AUTHORITY.has(messageOf(error)) || (error instanceof Error && AUTHORITY.has(messageOf(error.cause)));
}

/** Review EB B3: an item still failing is alerted again at most this often (and at once when its reason changes, C4). */
export const TICK_ITEM_REALERT_SECONDS = 300;
/** Review EB B3: an item of a live call with a caller still on it, failing this long since its first alert, pages `caller_stranded`. */
export const TICK_ITEM_STRANDED_SECONDS = 60;
/** The log line repeats at most once a minute per item while it keeps failing. */
const LOG_EVERY_MS = 60_000;
const lastLogged = new Map<string, number>();

/**
 * The incident: one tick item — a transfer, a visit, a command, an
 * observation, a receipt — whose decision throws used to throw out of the
 * tick and stop the worker (fail-stop), and a supervisor's restart would meet
 * the same item and stop again. Now that item is skipped for this tick (its
 * transaction rolled back, so nothing of it committed) and retried on the
 * next; the rest of the tick goes on. Lost authority still throws: that,
 * alone, stops the worker.
 *
 * Review EB B3: a skipped item is never silent for long. It raises
 * `alert.raised{kind: tick_item_failed}` on its first failure, again every
 * `TICK_ITEM_REALERT_SECONDS` while it keeps failing (`repeat`, and
 * `failingSince` from the first alert, so it survives a restart) and at once
 * when its reason changes (C4); the alert carries the call's scope where the
 * item has one. An item of a live call whose caller is still on it, failing
 * `TICK_ITEM_STRANDED_SECONDS` after its first alert, pages `caller_stranded`
 * once: nothing else may be left to move that caller on. A log line on the
 * first failure, on every alert and otherwise once a minute.
 *
 * Returns whether the item's work succeeded, so a caller iterating an ordered
 * stream (an interaction's observations, review EB B1) can hold back what
 * follows a failed item.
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
