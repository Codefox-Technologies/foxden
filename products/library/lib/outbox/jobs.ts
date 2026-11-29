/**
 * The delivery lane's jobs on the suite's queue (`packages/shared/src/jobs/outbox.ts`, table `job_outbox`).
 * Everything Library sends out, mail to a person, an event to Fennec, a document to Corsac, a page to the
 * renderer, a room's alert to Slack, is a `library.deliver.<destination>.<what>` job: enqueued in the transaction of the write that
 * causes it, and leased only by the lane (./worker.ts), which names the kinds its handlers declare. The
 * destination is part of the kind, so the metrics count each one's backlog and failures apart
 * (lib/ops/metrics.ts).
 *
 * The lane also consumes the write path's own events (lib/write/events.ts, `CONSUMED_EVENTS`): a new
 * version, a clash, a save refused in clash and a credential found are the `notice` destination's inputs,
 * each fanned out to the people it tells (./handlers/notices.ts). They keep their own
 * names, since the write path enqueues them, and count under `notice`.
 */
import { createJobOutbox, type JobRow } from "@codefox/shared/jobs/outbox.ts";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { WriteEvent } from "@/lib/write/events";

/**
 * §15.5: where a delivery goes, each measured on its own. Slack carries a room's alerts to its channel.
 * `notice` stays inside the install: a fan-out from one event to the people it tells
 * (./handlers/notices.ts), whose own mail is then an `email` delivery. `brain` stays inside too:
 * the brain's runs (./handlers/brain.ts), each writing as its agent identity.
 */
export const DESTINATIONS = ["email", "fennec", "corsac", "render", "slack", "notice", "brain"] as const;
export type Destination = (typeof DESTINATIONS)[number];

/** The write path's events the lane consumes, as the `notice` destination's inputs. Every one of them, since 0033. */
export const CONSUMED_EVENTS = ["library.version.created", "library.clash.opened", "library.clash.unsaved", "library.credential.flagged"] as const satisfies readonly WriteEvent[];
export type ConsumedEvent = (typeof CONSUMED_EVENTS)[number];

export type DeliveryKind = `library.deliver.${Destination}.${string}` | ConsumedEvent;

const KIND = /^library\.deliver\.([a-z]+)\.[a-z0-9][a-z0-9.-]*$/;

/** The destination a delivery kind names (a consumed write event's is `notice`), or null for any other kind. */
export function destinationOf(kind: string): Destination | null {
  if ((CONSUMED_EVENTS as readonly string[]).includes(kind)) return "notice";
  const destination = KIND.exec(kind)?.[1];
  return DESTINATIONS.find((d) => d === destination) ?? null;
}

export const deliveryOutbox = createJobOutbox<DbOrTx, DeliveryKind, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

/**
 * A delivery, in the caller's transaction. It is tried `LIBRARY_DELIVERY_ATTEMPTS` times unless the caller
 * says otherwise; the key makes enqueueing it twice a no-op (null).
 */
export async function enqueueDelivery(
  tx: DbOrTx,
  kind: DeliveryKind,
  payload: Record<string, unknown>,
  opts: { idempotencyKey: string; runAt?: Date; maxAttempts?: number },
): Promise<string | null> {
  if (!destinationOf(kind)) throw new Error(`${kind} is not a delivery: library.deliver.<${DESTINATIONS.join("|")}>.<what>`);
  return deliveryOutbox.enqueueJob(tx, kind, payload, { ...opts, maxAttempts: opts.maxAttempts ?? env().LIBRARY_DELIVERY_ATTEMPTS });
}

/** What a handler runs with: the database, the leased job, and whether this try is its last. */
export interface DeliveryContext {
  db: Db;
  job: JobRow;
  lastAttempt: boolean;
}

/** Delivers one job, or throws to have it tried again later (and given up on after its last try). */
export type DeliveryJob = (payload: Record<string, unknown>, ctx: DeliveryContext) => Promise<void>;

/** Work on a schedule beside the deliveries (a reconciliation, a digest): run once every `everyMs`, first at start. */
export interface PeriodicTask {
  name: string;
  everyMs: number;
  run(db: Db): Promise<void>;
}

/** What each module under ./handlers exports: the kinds it delivers, and its periodic tasks. */
export interface DeliveryHandlers {
  jobs: Partial<Record<DeliveryKind, DeliveryJob>>;
  periodic: readonly PeriodicTask[];
}
