import { and, asc, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import { CURRENT_KEY_VERSION, decryptSecret, encryptSecret, generateToken } from "@/common/crypto";
import type { Db, DbOrTx } from "@/db/client";
import { eventDeliveries, eventSubscriptions, suiteEvents } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import {
  SUITE_EVENT_TYPES,
  eventMatchesSubscription,
  type SuiteEvent,
  type SuiteEventType,
} from "@codefox/shared/contracts/suite-events.ts";
import { SUITE_EVENT_SUBSCRIBERS, type SuiteEventSubscriberApp } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { deliverSuiteEvent, nextEventDeliveryDelayMs } from "@codefox/shared/contracts/suite-events-delivery.ts";
import {
  OutboundBlockedError,
  parsePrivateTargets,
  resolveOutboundAddresses,
  type LookupFn,
  type PrivateTargets,
} from "@codefox/shared/net/outbound.ts";
import { env } from "@/config/env";
import { noteDeliveryGaveUp, noteDeliveryOk } from "@/modules/notifications/writers";

/**
 * The products push here from their own outbox and keep it if this service is down. `ingestSuiteEvents` stores
 * a batch and its `event_deliveries` rows in one transaction. `deliverDue` claims due rows FOR UPDATE SKIP
 * LOCKED and advances `next_attempt_at` in the claim, so two processes never send one twice and a crash
 * mid-send is a retry.
 */

/** A router's queue, not an archive. */
export const EVENT_RETENTION_DAYS = 7;
const DELIVERY_BATCH = 25;
/** A claimed row that is never settled (the process died mid-send) is due again after this. */
const CLAIM_LEASE_MS = 60_000;

export class SubscriptionRefused extends Error {
  readonly code: "bad_url" | "bad_types" | "bad_name" | "not_found" | "too_many";
  constructor(
    code: "bad_url" | "bad_types" | "bad_name" | "not_found" | "too_many",
    message: string,
  ) {
    super(message);
    this.code = code;
  }
}

export async function ingestSuiteEvents(db: Db, events: SuiteEvent[]) {
  if (events.length === 0) return { inserted: 0, duplicates: 0, deliveries: 0 };
  return db.transaction(async (tx) => {
    const rows = events.map((e) => ({
      id: newId("sev"),
      product: e.product,
      eventId: e.id,
      type: e.type,
      occurredAt: new Date(e.occurredAt),
      event: e,
    }));
    const inserted = await tx
      .insert(suiteEvents)
      .values(rows)
      .onConflictDoNothing({ target: [suiteEvents.product, suiteEvents.eventId] })
      .returning({ id: suiteEvents.id, type: suiteEvents.type });

    // Only first-seen events fan out: a producer's retry must not send a subscriber the same event twice.
    let deliveries = 0;
    if (inserted.length > 0) {
      const subs = await tx.select().from(eventSubscriptions).where(eq(eventSubscriptions.enabled, true));
      const values = inserted.flatMap((ev) =>
        subs
          // A product's own row gets exactly the types it asked for: its empty list is nothing, never everything.
          .filter((s) => (s.app ? s.types.includes(ev.type) : eventMatchesSubscription({ type: ev.type as SuiteEvent["type"] }, s)))
          .map((s) => ({ id: newId("edl"), subscriptionId: s.id, suiteEventId: ev.id })),
      );
      if (values.length > 0) {
        await tx.insert(eventDeliveries).values(values).onConflictDoNothing();
        deliveries = values.length;
      }
    }
    return { inserted: inserted.length, duplicates: rows.length - inserted.length, deliveries };
  });
}

const MAX_SUBSCRIPTIONS = 50;

interface SubscriptionView {
  id: string;
  name: string;
  url: string;
  types: string[];
  enabled: boolean;
  /** The suite product whose own subscription this is (0042), or null for an operator's. */
  app: string | null;
  createdAt: Date;
}

const view = (r: typeof eventSubscriptions.$inferSelect): SubscriptionView => ({
  id: r.id,
  name: r.name,
  url: r.url,
  types: r.types,
  enabled: r.enabled,
  app: r.app,
  createdAt: r.createdAt,
});

export async function listSubscriptions(db: DbOrTx): Promise<SubscriptionView[]> {
  const rows = await db.select().from(eventSubscriptions).orderBy(asc(eventSubscriptions.createdAt));
  return rows.map(view);
}

/** None while `SUITE_EVENTS_PRIVATE_TARGETS` is unset or malformed. */
export function privateTargetsFromEnv(): PrivateTargets | undefined {
  return parsePrivateTargets(env().SUITE_EVENTS_PRIVATE_TARGETS).targets ?? undefined;
}

/** So a typo is refused where the operator is looking; checked again at every send. */
async function vetUrl(url: string, lookup?: LookupFn, privateTargets?: PrivateTargets): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SubscriptionRefused("bad_url", "That is not a valid URL.");
  }
  // http is for a private host the operator named, which resolveOutboundAddresses then judges.
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && privateTargets)) {
    throw new SubscriptionRefused("bad_url", "The URL must be https.");
  }
  if (parsed.username || parsed.password) {
    throw new SubscriptionRefused("bad_url", "Put no credentials in the URL; the delivery is signed.");
  }
  try {
    await resolveOutboundAddresses(url, { subject: "event subscription URL", requireHttps: true, lookup, privateTargets });
  } catch (error) {
    throw new SubscriptionRefused(
      "bad_url",
      error instanceof OutboundBlockedError
        ? `That address is not allowed (${error.message}).`
        : "That host does not resolve.",
    );
  }
}

interface CreateSubscriptionInput {
  name: string;
  url: string;
  /** Empty or omitted: every type. */
  types?: string[];
  /** 16 characters or more. Omitted: one is generated and returned once. */
  secret?: string;
  actorIdentityId: string;
  lookup?: LookupFn;
  privateTargets?: PrivateTargets;
}

export async function createSubscription(
  db: Db,
  input: CreateSubscriptionInput,
): Promise<{ subscription: SubscriptionView; secret: string; generated: boolean }> {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new SubscriptionRefused("bad_name", "Name is required (80 characters at most).");
  const types = [...new Set(input.types ?? [])];
  const unknown = types.filter((t) => !(SUITE_EVENT_TYPES as string[]).includes(t));
  if (unknown.length > 0) {
    throw new SubscriptionRefused("bad_types", `Unknown event type: ${unknown.join(", ")}. Known: ${SUITE_EVENT_TYPES.join(", ")}.`);
  }
  const supplied = input.secret?.trim();
  if (supplied !== undefined && supplied.length > 0 && supplied.length < 16) {
    throw new SubscriptionRefused("bad_url", "A signing secret must be at least 16 characters.");
  }
  await vetUrl(input.url.trim(), input.lookup, input.privateTargets ?? privateTargetsFromEnv());

  const secret = supplied || `whsec_${generateToken()}`;
  const id = newId("esb");
  return db.transaction(async (tx) => {
    const [counted] = await tx.select({ count: sql<number>`count(*)::int` }).from(eventSubscriptions);
    if ((counted?.count ?? 0) >= MAX_SUBSCRIPTIONS) {
      throw new SubscriptionRefused("too_many", `At most ${MAX_SUBSCRIPTIONS} subscriptions. Delete one first.`);
    }
    const [row] = await tx
      .insert(eventSubscriptions)
      .values({
        id,
        name,
        url: input.url.trim(),
        secretEncrypted: encryptSecret(secret, "event_subscription"),
        secretVersion: CURRENT_KEY_VERSION,
        types,
        createdBy: input.actorIdentityId,
      })
      .returning();
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId,
      action: "event_subscription.created",
      entityType: "event_subscription",
      entityId: id,
      // The URL's host and the filter, never the secret.
      after: { name, host: new URL(row!.url).host, types },
    });
    return { subscription: view(row!), secret, generated: !supplied };
  });
}

/**
 * `url` is the product's origin as this console resolves it, never an address from the ask. No types removes
 * the row. **An operator's pause holds:** a paused row is never deleted or switched back on by an ask, so a
 * product cannot resume what the operator stopped. Answers what is delivered now.
 */
export async function setAppSubscription(
  db: Db,
  input: { app: SuiteEventSubscriberApp; types: SuiteEventType[]; url: string; deliverySecret: string },
): Promise<{ types: SuiteEventType[]; enabled: boolean }> {
  const types = [...new Set(input.types)];
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`event-subscription:app:${input.app}`}))`);
    const [held] = await tx.select().from(eventSubscriptions).where(eq(eventSubscriptions.app, input.app));
    if (types.length === 0 && held && !held.enabled) {
      if (held.types.length > 0) {
        await tx.update(eventSubscriptions).set({ types: [] }).where(eq(eventSubscriptions.id, held.id));
        await writeAudit(tx, { actorIdentityId: null, action: "event_subscription.app_set", entityType: "event_subscription", entityId: held.id, before: { types: held.types }, after: { app: input.app, types: [] } });
      }
      return { types: [], enabled: false };
    }
    if (types.length === 0) {
      if (held) {
        await tx.delete(eventSubscriptions).where(eq(eventSubscriptions.id, held.id));
        await writeAudit(tx, { actorIdentityId: null, action: "event_subscription.app_removed", entityType: "event_subscription", entityId: held.id, before: { app: input.app, types: held.types } });
      }
      return { types: [], enabled: false };
    }
    const secret = { secretEncrypted: encryptSecret(input.deliverySecret, "event_subscription"), secretVersion: CURRENT_KEY_VERSION };
    if (held) {
      const same = held.url === input.url && JSON.stringify([...held.types].sort()) === JSON.stringify([...types].sort());
      // Written every time: the product's hourly ask is how a rotated feed secret reaches its deliveries.
      await tx.update(eventSubscriptions).set({ url: input.url, types, ...secret }).where(eq(eventSubscriptions.id, held.id));
      if (!same) await writeAudit(tx, { actorIdentityId: null, action: "event_subscription.app_set", entityType: "event_subscription", entityId: held.id, before: { types: held.types }, after: { app: input.app, host: new URL(input.url).host, types } });
      return { types, enabled: held.enabled };
    }
    const id = newId("esb");
    await tx.insert(eventSubscriptions).values({ id, name: SUITE_EVENT_SUBSCRIBERS[input.app].name, url: input.url, types, app: input.app, createdBy: null, ...secret });
    await writeAudit(tx, { actorIdentityId: null, action: "event_subscription.app_set", entityType: "event_subscription", entityId: id, after: { app: input.app, host: new URL(input.url).host, types } });
    return { types, enabled: true };
  });
}

/**
 * Its own origin's host, beside whatever private hosts the operator listed: a product on the same box is often
 * a private address that an outside agent's URL may never be. Link-local and metadata addresses stay refused
 * (`parsePrivateTargets`).
 */
function appTargets(url: string): PrivateTargets | undefined {
  const host = new URL(url).hostname;
  const listed = env().SUITE_EVENTS_PRIVATE_TARGETS ?? "";
  return parsePrivateTargets([listed, host].filter(Boolean).join(",")).targets ?? privateTargetsFromEnv();
}

export async function deleteSubscription(db: Db, id: string, actorIdentityId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx.delete(eventSubscriptions).where(eq(eventSubscriptions.id, id)).returning();
    if (!row) return false;
    await writeAudit(tx, {
      actorIdentityId,
      action: "event_subscription.deleted",
      entityType: "event_subscription",
      entityId: id,
      before: { name: row.name, host: new URL(row.url).host, types: row.types },
    });
    return true;
  });
}

export async function setSubscriptionEnabled(db: Db, id: string, enabled: boolean, actorIdentityId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(eventSubscriptions)
      .set({ enabled })
      .where(eq(eventSubscriptions.id, id))
      .returning({ id: eventSubscriptions.id });
    if (!row) return false;
    await writeAudit(tx, {
      actorIdentityId,
      action: enabled ? "event_subscription.enabled" : "event_subscription.disabled",
      entityType: "event_subscription",
      entityId: id,
    });
    return true;
  });
}

export interface DeliverOptions {
  now?: () => Date;
  lookup?: LookupFn;
  allowPrivate?: boolean;
  privateTargets?: PrivateTargets;
  batch?: number;
}

export async function deliverDue(db: Db, opts: DeliverOptions = {}): Promise<{ attempted: number; delivered: number }> {
  const now = opts.now ?? (() => new Date());
  const claimed = await db.transaction(async (tx) => {
    const due = await tx
      .select({ id: eventDeliveries.id })
      .from(eventDeliveries)
      .where(and(eq(eventDeliveries.status, "pending"), lte(eventDeliveries.nextAttemptAt, now())))
      .orderBy(asc(eventDeliveries.nextAttemptAt))
      .limit(opts.batch ?? DELIVERY_BATCH)
      .for("update", { skipLocked: true });
    if (due.length === 0) return [];
    // Claiming advances the clock: a process that dies mid-send leaves a row that is due again in a minute.
    await tx
      .update(eventDeliveries)
      .set({ nextAttemptAt: new Date(now().getTime() + CLAIM_LEASE_MS) })
      .where(inArray(eventDeliveries.id, due.map((d) => d.id)));
    return due.map((d) => d.id);
  });
  if (claimed.length === 0) return { attempted: 0, delivered: 0 };

  const rows = await db
    .select({ delivery: eventDeliveries, sub: eventSubscriptions, event: suiteEvents })
    .from(eventDeliveries)
    .innerJoin(eventSubscriptions, eq(eventSubscriptions.id, eventDeliveries.subscriptionId))
    .innerJoin(suiteEvents, eq(suiteEvents.id, eventDeliveries.suiteEventId))
    .where(inArray(eventDeliveries.id, claimed));

  const privateTargets = opts.privateTargets ?? privateTargetsFromEnv();
  let delivered = 0;
  for (const { delivery, sub, event } of rows) {
    if (!sub.enabled) {
      await db.update(eventDeliveries).set({ status: "dead", lastError: "subscription disabled" }).where(eq(eventDeliveries.id, delivery.id));
      continue;
    }
    const result = await deliverSuiteEvent({
      url: sub.url,
      secret: decryptSecret(sub.secretEncrypted, "event_subscription", sub.secretVersion),
      event: event.event,
      lookup: opts.lookup,
      allowPrivate: opts.allowPrivate,
      // A suite product's own row may reach the product's own origin.
      privateTargets: sub.app ? (opts.privateTargets ?? appTargets(sub.url)) : privateTargets,
      now: now(),
    });
    const attempts = delivery.attempts + 1;
    if (result.ok) {
      delivered++;
      await db
        .update(eventDeliveries)
        .set({ status: "delivered", attempts, lastStatus: result.status, lastError: null, deliveredAt: now() })
        .where(eq(eventDeliveries.id, delivery.id));
      await noteDeliveryOk(db, sub.id);
      continue;
    }
    const delay = result.permanent ? null : nextEventDeliveryDelayMs(attempts, result.retryAfterMs);
    await db
      .update(eventDeliveries)
      .set(
        delay === null
          ? { status: "dead", attempts, lastStatus: result.status, lastError: result.error }
          : { attempts, lastStatus: result.status, lastError: result.error, nextAttemptAt: new Date(now().getTime() + delay) },
      )
      .where(eq(eventDeliveries.id, delivery.id));
    // Told once when this endpoint starts failing for good, again only after it recovers.
    if (delay === null) await noteDeliveryGaveUp(db, sub.id, attempts);
  }
  return { attempted: rows.length, delivered };
}

export async function purgeSuiteEvents(db: Db, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - EVENT_RETENTION_DAYS * 86_400_000);
  const gone = await db.delete(suiteEvents).where(lt(suiteEvents.receivedAt, cutoff)).returning({ id: suiteEvents.id });
  return gone.length;
}

export async function lastDeliveries(db: DbOrTx) {
  const rows = await db
    .selectDistinctOn([eventDeliveries.subscriptionId], {
      subscriptionId: eventDeliveries.subscriptionId,
      type: suiteEvents.type,
      status: eventDeliveries.status,
      attempts: eventDeliveries.attempts,
      lastStatus: eventDeliveries.lastStatus,
      lastError: eventDeliveries.lastError,
      at: sql<Date>`coalesce(${eventDeliveries.deliveredAt}, ${eventDeliveries.createdAt})`.mapWith(eventDeliveries.createdAt),
    })
    .from(eventDeliveries)
    .innerJoin(suiteEvents, eq(suiteEvents.id, eventDeliveries.suiteEventId))
    .orderBy(eventDeliveries.subscriptionId, desc(eventDeliveries.createdAt));
  return new Map(rows.map((row) => [row.subscriptionId, row]));
}
