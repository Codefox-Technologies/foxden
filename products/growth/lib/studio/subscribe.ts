import { and, eq, isNull, sql } from "drizzle-orm";
import { LATER_SUBSCRIBER_TYPES } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { askSuiteSubscription } from "@codefox/shared/contracts/suite-events-client.ts";
import type { SuiteEventType } from "@codefox/shared/contracts/suite-events.ts";
import { adminConnected, env, type Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { studioRoutines } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { materialOn } from "./settings";

/**
 * Asked for only while a routine that drafts after a meeting is on. Asked when a routine changes, at each worker
 * start and once an hour, so a deleted row or a rotated secret mends within the hour; asked with no types when the
 * last one goes, which removes it. The ask is Growth's one subscription: the union of what every handler wants
 * (`lib/suite-events/subscribe.ts`).
 */
export async function wantedTypes(dbx: DbOrTx, e: Env = env()): Promise<SuiteEventType[]> {
  // Material off on this server: Growth asks for nothing (and removes what it asked before).
  if (!materialOn(e)) return [];
  const [row] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(studioRoutines)
    .where(and(eq(studioRoutines.on, true), isNull(studioRoutines.removedAt), sql`${studioRoutines.schedule}->>'kind' = 'after_meeting'`));
  return (row?.n ?? 0) > 0 ? ["arctic.meeting.ended"] : [];
}

export async function subscriptionChanged(dbx: DbOrTx, at: Date = new Date()): Promise<void> {
  await enqueueJob(dbx, "studio.subscribe", {}, { idempotencyKey: `studio.subscribe:${at.toISOString()}` });
}

async function allWanted(dbx: DbOrTx, e: Env): Promise<SuiteEventType[]> {
  return (await import("@/lib/suite-events/subscribe")).suiteWantedTypes(dbx, e);
}

/**
 * An Admin that does not answer throws, so it is tried again. An older Admin refuses the whole ask for a type it does
 * not know (`LATER_SUBSCRIBER_TYPES`): Growth asks again without those types, so everything it heard before still
 * comes.
 */
export async function tellAdmin(db: Db, deps: { env?: Env; fetchImpl?: typeof fetch } = {}): Promise<"not_connected" | "subscribed" | string> {
  const e = deps.env ?? env();
  if (!adminConnected(e)) return "not_connected";
  const ask = (types: SuiteEventType[]) => askSuiteSubscription({ adminOrigin: e.CODEFOX_AUTH_ORIGIN!, secret: e.CODEFOX_AUTH_FEED_SECRET!, app: "growth", types, fetchImpl: deps.fetchImpl });
  const wanted = await allWanted(db, e);
  let asked = await ask(wanted);
  const older = wanted.filter((t) => !LATER_SUBSCRIBER_TYPES.includes(t));
  if (!asked.ok && asked.why === "unreadable" && older.length < wanted.length) asked = await ask(older);
  if (!asked.ok && asked.why === "unreachable") throw new Error("Foxden Admin did not answer the subscription ask.");
  return asked.ok ? "subscribed" : asked.why;
}

/**
 * With material off, Admin is told the empty list once, so an older subscription goes instead of Admin delivering
 * meetings to a door that refuses them.
 */
export async function subscribeOnBoot(db: Db, at: Date, e: Env = env()): Promise<boolean> {
  if (!adminConnected(e)) return false;
  if (!materialOn(e)) {
    await enqueueJob(db, "studio.subscribe", {}, { idempotencyKey: `studio.subscribe:off:${at.toISOString().slice(0, 13)}` });
    return true;
  }
  return resubscribe(db, at, e);
}

export async function resubscribe(db: Db, at: Date, e: Env = env()): Promise<boolean> {
  if (!adminConnected(e) || !(await allWanted(db, e)).length) return false;
  await enqueueJob(db, "studio.subscribe", {}, { idempotencyKey: `studio.subscribe:hour:${at.toISOString().slice(0, 13)}`, maxAttempts: 1 });
  return true;
}
