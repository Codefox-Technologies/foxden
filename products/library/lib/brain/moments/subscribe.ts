/**
 * Library's subscription to the suite's events (H11), on
 * `@codefox/shared/contracts/suite-event-subscribers.ts`: Library asks Foxden Admin for exactly the event types of the
 * moments switched on in any organisation here, and Admin keeps one subscription for it, delivered to
 * `/api/suite/events` like any other.
 *
 * - **Asked when a switch changes**, by a job (`library.deliver.brain.suite-events`) the change enqueues in its own
 *   transaction, retried like every delivery while Admin does not answer.
 * - **Asked again every hour while anything is on**, once a sweep, so a row an operator deleted, a feed secret rotated
 *   on either side, or a message that never arrived is mended within the hour; and **at every worker start** (the
 *   sweep runs first at start, under a key this boot alone holds), so a restart after a rotation mends it at once; and
 *   **when the door refuses a delivery's signature** (at most once in five minutes), which is how a rotation shows.
 *   Never for a box where nothing was ever switched on: an upgrade asks Admin nothing.
 * - **Admin's answer is kept** (`suite_event_subscription`), so the Brain screen says whether Admin delivers, and why
 *   not: not connected, an Admin older than this, refused, no origin for Library on Admin, paused by an operator.
 */
import { askSuiteSubscription, type SuiteSubscriptionFailure } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import type { SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { adminPeer, env, type Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainMomentOn, brainSettings, jobOutbox, suiteEventSubscription } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { capeCallsHeld } from "./cape";
import { MOMENT_IDS, MOMENTS, momentOptions } from "./registry";

export const SUBSCRIBE_JOB = "library.deliver.brain.suite-events" as const;

/** This process's own mark, so the first sweep after a start asks Admin even inside an hour another process asked in. */
const BOOT = randomBytes(6).toString("hex");

export type SubscriptionState = "not_configured" | SuiteSubscriptionFailure | "subscribed";

/** What each state means to an admin reading the Brain screen. */
export const SUBSCRIPTION_WORDS: Record<SubscriptionState, string> = {
  not_configured: "Vulpes is not connected to Foxden Admin, which carries the suite's events. Whoever looks after the server connects the two.",
  not_offered: "Foxden Admin does not take Vulpes' subscription yet: it is older than this Vulpes. Update Admin.",
  refused: "Foxden Admin refused Vulpes' request: the secret the two share does not match. Whoever looks after the server sets it again on both.",
  no_origin: "Foxden Admin does not know Vulpes' address yet. Whoever looks after the server gives it to Admin.",
  unreachable: "Foxden Admin did not answer just now. Vulpes asks again.",
  unreadable: "Foxden Admin's answer could not be read: it may be older or newer than this Vulpes.",
  subscribed: "Foxden Admin delivers these events to Vulpes.",
};

/**
 * The event types of the moments switched on in any organisation here: what Library asks Admin for. And the event that
 * withdraws what a moment filed (`withdrawnBy`, H14's `cape.call.deleted`) while that moment is on, or while anything
 * it filed is still held after it was switched off: a deletion is never switched off.
 */
export async function wantedTypes(db: DbOrTx): Promise<SuiteEventType[]> {
  const rows = await db.select({ enabled: brainSettings.enabled, options: brainSettings.options }).from(brainSettings).where(eq(brainSettings.capability, "moments"));
  const on = new Set<SuiteEventType>();
  for (const r of rows) {
    if (!r.enabled) continue;
    const options = momentOptions(r.options);
    for (const m of MOMENT_IDS) {
      if (!options[m]) continue;
      on.add(MOMENTS[m].type);
      const withdrawnBy = MOMENTS[m].withdrawnBy;
      if (withdrawnBy) on.add(withdrawnBy);
    }
  }
  if (await capeCallsHeld(db)) on.add("cape.call.deleted");
  return [...on].sort();
}

type MomentsState = { on: boolean; options: Record<string, unknown> };

/**
 * A switch changed, in the change's transaction: each moment that went on is marked on from now (`brain_moment_on`,
 * so it acts only on what happens after: nothing signed before, nothing signed while it was off), each that went off
 * loses its mark, and Admin is told by a job.
 */
export async function momentsChanged(tx: DbOrTx, organisationId: string, was: MomentsState, next: MomentsState, at: Date): Promise<void> {
  const before = momentOptions(was.options);
  const after = momentOptions(next.options);
  for (const m of MOMENT_IDS) {
    const wasOn = was.on && before[m];
    const nowOn = next.on && after[m];
    if (!wasOn && nowOn) await tx.insert(brainMomentOn).values({ organisationId, moment: m, onSince: at }).onConflictDoUpdate({ target: [brainMomentOn.organisationId, brainMomentOn.moment], set: { onSince: at } });
    if (wasOn && !nowOn) await tx.delete(brainMomentOn).where(and(eq(brainMomentOn.organisationId, organisationId), eq(brainMomentOn.moment, m)));
  }
  await enqueueDelivery(tx, SUBSCRIBE_JOB, {}, { idempotencyKey: `${SUBSCRIBE_JOB}:${at.toISOString()}` });
}

export interface SubscribeDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/** Asks Admin for what is wanted now, and keeps the answer. The job's handler: an Admin that does not answer throws, so it is tried again. */
export async function tellAdmin(db: Db, deps: SubscribeDeps = {}): Promise<SubscriptionState> {
  const now = deps.now ?? (() => new Date());
  const peer = adminPeer(deps.env ?? env());
  if (!peer) return "not_configured";
  const types = await wantedTypes(db);
  const asked = await askSuiteSubscription({ adminOrigin: peer.origin, secret: peer.secret, app: "library", types, fetchImpl: deps.fetchImpl, now });
  const at = now();
  const set = asked.ok
    ? { asked: types, askedAt: at, status: "subscribed" as const, types: asked.answer.types, enabled: asked.answer.enabled, answeredAt: at }
    : { asked: types, askedAt: at, status: asked.why };
  await db.insert(suiteEventSubscription).values({ id: "admin", ...set }).onConflictDoUpdate({ target: suiteEventSubscription.id, set });
  if (!asked.ok && asked.why === "unreachable") throw new Error(SUBSCRIPTION_WORDS.unreachable);
  return asked.ok ? "subscribed" : asked.why;
}

/** What Library last asked Admin for and what Admin answered, or null while it never asked. */
export async function subscription(db: DbOrTx) {
  const [row] = await db.select().from(suiteEventSubscription).where(eq(suiteEventSubscription.id, "admin"));
  return row ?? null;
}

/**
 * The hourly brain sweep's ask: while anything is switched on, or Admin was last told something it may still hold,
 * Admin is asked again, one try (the next hour's sweep is its retry), and never while an ask is still queued.
 * Answers whether it queued one.
 */
export async function sweepSubscription(db: Db, now = new Date(), e: Env = env()): Promise<boolean> {
  if (!adminPeer(e)) return false;
  const types = await wantedTypes(db);
  const held = await subscription(db);
  const mayHold = !!held && (held.asked.length > 0 || (held.types?.length ?? 0) > 0);
  if (types.length === 0 && !mayHold) return false;
  const [pending] = await db.select({ id: jobOutbox.id }).from(jobOutbox).where(and(eq(jobOutbox.kind, SUBSCRIBE_JOB), inArray(jobOutbox.status, ["pending", "running", "failed"]))).limit(1);
  if (pending) return false;
  return !!(await enqueueDelivery(db, SUBSCRIBE_JOB, {}, { idempotencyKey: `${SUBSCRIBE_JOB}:sweep:${BOOT}:${now.toISOString().slice(0, 13)}`, maxAttempts: 1 }));
}

/**
 * The door refused a delivery's signature: the likeliest cause is a feed secret rotated on one side, which Admin learns
 * only from an ask. Queued at most once in any five minutes, whoever sent the delivery, so a forger cannot pile asks up.
 */
export async function reaskAfterRefusal(db: Db, now = new Date(), e: Env = env()): Promise<boolean> {
  if (!adminPeer(e)) return false;
  const window = Math.floor(now.getTime() / 300_000);
  return !!(await enqueueDelivery(db, SUBSCRIBE_JOB, {}, { idempotencyKey: `${SUBSCRIBE_JOB}:refused:${window}`, maxAttempts: 1 }));
}
