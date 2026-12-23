import { and, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { pushSubscriptions, users } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";
import { writeAudit } from "@/modules/activities/service";
import { notificationRule, ruleAudience, type NotificationEvent } from "./rules";
import { writeNotice, type NoticeKind } from "./inbox";

/**
 * Fan-out goes through the outbox, so a push survives a crash and never blocks the triggering transaction.
 * A no-op without VAPID keys.
 */

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  /** Notifications sharing a tag replace each other on the device rather than stacking. */
  tag?: string;
  /** Each button opens its own URL. Where the platform has no actions, a plain tap opens `url`. */
  actions?: Array<{ action: string; title: string; url: string }>;
  /** What the bell files it under; read off `url` when not given (`inbox.ts`). */
  kind?: NoticeKind;
}

interface PushOptions {
  /**
   * How long the push service holds the message for a phone that is off. web-push's default is four weeks,
   * which is wrong for "opened it just now".
   */
  ttlSeconds?: number;
  /**
   * `high` wakes a phone that is asleep; the default waits for a dozing Android device's next maintenance
   * window.
   */
  urgency?: "very-low" | "low" | "normal" | "high";
}

export async function saveSubscription(
  db: DbOrTx,
  userId: string,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
  await db
    .insert(pushSubscriptions)
    .values({
      id: newId("psh"),
      userId,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, failedAt: null },
    });
}

export async function removeSubscription(
  db: DbOrTx,
  userId: string,
  endpoint: string,
): Promise<void> {
  // Scoped to the caller, so nobody can delete another user's subscription by replaying its endpoint URL.
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

/**
 * VAPID keys being set does not mean a person is notified: a subscription lives in a browser, and
 * `notifyUsers` queues nothing for a user with none.
 */
export async function pushSubscriptionCounts(db: DbOrTx): Promise<Map<string, number>> {
  const rows = await db
    .select({ userId: pushSubscriptions.userId, n: dsql<number>`count(*)::int` })
    .from(pushSubscriptions)
    .groupBy(pushSubscriptions.userId);
  return new Map(rows.map((r) => [r.userId, r.n]));
}

/**
 * Returns how many devices the push was queued for; the bell has it either way. A disabled user is never a
 * target, however named: their browser's subscription outlives their access.
 */
export async function notifyUsers(
  tx: DbOrTx,
  userIds: string[] | "admins" | "all",
  payload: PushPayload,
  opts: PushOptions = {},
): Promise<number> {
  const active = isNull(users.disabledAt);
  const who =
    userIds === "admins"
      ? and(active, eq(users.role, "admin"))
      : userIds === "all"
        ? active
        : userIds.length > 0
          ? and(active, inArray(users.id, userIds))
          : null;
  if (!who) return 0;
  const targets = (await tx.select({ id: users.id }).from(users).where(who)).map((r) => r.id);
  if (targets.length === 0) return 0;

  // In a savepoint and best effort: a bell row that cannot be written must never undo the change that raised
  // the notice.
  try {
    await tx.transaction((sp) => writeNotice(sp, targets, payload));
  } catch (err) {
    console.error("[notifications] feed write failed", { title: payload.title, err });
  }

  const subs = await tx
    .select()
    .from(pushSubscriptions)
    .where(inArray(pushSubscriptions.userId, targets));

  for (const sub of subs) {
    await enqueueJob(tx, "push.send", {
      subscriptionId: sub.id,
      endpoint: sub.endpoint,
      p256dh: sub.p256dh,
      auth: sub.auth,
      payload: { ...payload },
      ...(opts.ttlSeconds !== undefined ? { ttl: opts.ttlSeconds } : {}),
      ...(opts.urgency ? { urgency: opts.urgency } : {}),
    });
  }
  return subs.length;
}

/**
 * A link to the person's switch and not a one-tap mute: a tap on a notification is a GET, and a GET must
 * not change anything.
 */
export const NEW_LEAD_ALERTS_HREF = "/settings/account?alerts=new-leads";

/**
 * Tells whom the event's rule names, less anyone who switched these off for themselves, and only for a
 * channel in `new_lead_alert_sources`. `ownerId` is the lead's, for a rule that tells the owner.
 */
export async function notifyNewLead(
  tx: DbOrTx,
  source: string,
  payload: PushPayload,
  opts: { event?: "new_lead" | "repeat_enquiry" | "referral"; ownerId?: string | null } = {},
): Promise<number> {
  const settings = await getSettings(tx);
  if (!settings.newLeadAlertSources.includes(source)) return 0;
  const listening = await ruleAudience(tx, await notificationRule(tx, opts.event ?? "new_lead"), opts.ownerId);
  if (listening.length === 0) return 0;
  return notifyUsers(tx, listening, {
    ...payload,
    actions: [...(payload.actions ?? []), { action: "alerts", title: "Stop these alerts", url: NEW_LEAD_ALERTS_HREF }],
  });
}

/** The owner is `ownerId`'s. Nothing when the rule is off or tells nobody. */
export async function notifyByRule(
  tx: DbOrTx,
  event: NotificationEvent,
  ownerId: string | null | undefined,
  payload: PushPayload,
  opts: PushOptions = {},
): Promise<number> {
  const who = await ruleAudience(tx, await notificationRule(tx, event), ownerId);
  return who.length ? notifyUsers(tx, who, payload, opts) : 0;
}

export async function newLeadAlertsFor(db: DbOrTx, userId: string): Promise<{ newLeads: boolean; team: boolean }> {
  const [[row], settings] = await Promise.all([
    db.select({ on: users.newLeadAlerts }).from(users).where(eq(users.id, userId)).limit(1),
    getSettings(db),
  ]);
  return { newLeads: row?.on ?? true, team: settings.newLeadAlerts };
}

/** Anyone may, for themselves only. Audited. */
export async function setMyNewLeadAlerts(tx: DbOrTx, userId: string, on: boolean): Promise<{ newLeads: boolean; team: boolean }> {
  const [before] = await tx.select({ on: users.newLeadAlerts }).from(users).where(eq(users.id, userId)).limit(1);
  if (!before) throw new Error("No such user.");
  if (before.on !== on) {
    await tx.update(users).set({ newLeadAlerts: on }).where(eq(users.id, userId));
    await writeAudit(tx, {
      actorUserId: userId,
      action: "user.new_lead_alerts",
      entityType: "user",
      entityId: userId,
      before: { newLeadAlerts: before.on },
      after: { newLeadAlerts: on },
    });
  }
  return newLeadAlertsFor(tx, userId);
}
