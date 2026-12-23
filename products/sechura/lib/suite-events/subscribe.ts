import { sql } from "drizzle-orm";
import { NEVER_LIVE } from "@/lib/automations/view/visible";
import { askSuiteSubscription, type SuiteSubscriptionFailure } from "@codefox/shared/contracts/suite-events-client.ts";
import type { SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { env, type Env } from "@/lib/config/env";
import type { Id } from "@/lib/core/types";
import { one, rows, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { enqueueJob, type DbOrTx } from "@/lib/jobs/service";
import { momentFor, type SuiteMoment } from "./moments";

/**
 * Sechura asks Admin for exactly the event types its automations start from.
 * - An install where no automation names a suite event asks nothing, so connecting to Admin sends nothing
 * by itself.
 * - Asked in a publishing change's transaction, at each worker start and once an hour, so a removed
 * subscription or a rotated feed secret is mended within the hour.
 * - Taken back when the last one goes: an ask that names nothing removes the subscription.
 */
export const SUBSCRIBE_JOB = "suite.subscribe" as const;
export const SUBSCRIBE_EVERY_MS = 60 * 60_000;

/** Null while Sechura runs alone. */
export function adminPeer(e: Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET"> = env()): { origin: string; secret: string } | null {
  return e.CODEFOX_AUTH_ORIGIN && e.CODEFOX_AUTH_FEED_SECRET ? { origin: e.CODEFOX_AUTH_ORIGIN, secret: e.CODEFOX_AUTH_FEED_SECRET } : null;
}

/**
 * Not archived, by the trigger of the live version, in the workspace Admin is connected to: the events are
 * that company's, so no other workspace here is ever offered one.
 */
const suiteTriggers = sql`
  FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version AND NOT ${NEVER_LIVE}
  WHERE a.workspace_id = (SELECT id FROM workspace ORDER BY created_at LIMIT 1)
    AND a.archived_at IS NULL AND v.definition->'trigger'->>'kind' = 'suite.event'`;

/** A trigger naming an event no app sends yet wants nothing. */
export async function wantedTypes(tx: Tx): Promise<SuiteEventType[]> {
  const named = await rows<{ source: string; event: string }>(tx, sql`
    SELECT DISTINCT v.definition->'trigger'->>'source' AS source, v.definition->'trigger'->>'event' AS event ${suiteTriggers}`);
  return [...new Set(named.flatMap((n) => momentFor(n.source, n.event)?.type ?? []))].sort();
}

/** Null while no automation starts from it. */
export async function workspaceFor(tx: Tx, moment: SuiteMoment): Promise<Id | null> {
  const found = await one<{ workspace_id: Id }>(tx, sql`
    SELECT a.workspace_id ${suiteTriggers}
      AND v.definition->'trigger'->>'source' = ${moment.source} AND v.definition->'trigger'->>'event' = ${moment.event} LIMIT 1`);
  return found?.workspace_id ?? null;
}

export type Told = "not_connected" | "subscribed" | SuiteSubscriptionFailure;

/**
 * An Admin that does not answer throws, so the job is tried again; any other refusal is logged and waits
 * for the next hour's ask.
 */
export async function tellAdmin(deps: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<Told> {
  const peer = adminPeer(deps.env ?? env());
  if (!peer) return "not_connected";
  const types = await withReadSnapshot(wantedTypes);
  const asked = await askSuiteSubscription({ adminOrigin: peer.origin, secret: peer.secret, app: "sechura", types, fetchImpl: deps.fetchImpl });
  if (asked.ok) return "subscribed";
  if (asked.why === "unreachable") throw new Error("Foxden Admin did not answer the suite events ask.");
  console.warn(`[suite-events] Foxden Admin did not take the subscription: ${asked.why}`);
  return asked.why;
}

/**
 * A change's ask (`ask`) goes whatever is wanted, since naming nothing is how the subscription is taken
 * back; the hourly one goes only while an automation wants an event.
 */
export async function runSubscribeJob(payload: Record<string, unknown>, deps: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<Told | "nothing_wanted"> {
  if (!adminPeer(deps.env ?? env())) return "not_connected";
  if (payload.ask !== true && (await withReadSnapshot(wantedTypes)).length === 0) return "nothing_wanted";
  return tellAdmin(deps);
}

/** By a job, in the change's own transaction. */
export async function subscriptionChanged(conn: DbOrTx, e: Env = env()): Promise<void> {
  if (!adminPeer(e)) return;
  await enqueueJob(conn, SUBSCRIBE_JOB, { ask: true }, { idempotencyKey: `${SUBSCRIBE_JOB}:changed:${newId()}` });
}

/** One ask in any hour, so a stale subscription goes and asks never pile up. */
export async function subscriptionUnwanted(conn: DbOrTx, now = new Date(), e: Env = env()): Promise<void> {
  if (!adminPeer(e)) return;
  await enqueueJob(conn, SUBSCRIBE_JOB, { ask: true }, { idempotencyKey: `${SUBSCRIBE_JOB}:unwanted:${now.toISOString().slice(0, 13)}` });
}
