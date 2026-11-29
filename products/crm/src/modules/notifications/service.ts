import { and, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { pushSubscriptions, users } from "@/db/schema";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";
import { writeAudit } from "@/modules/activities/service";
import { notificationRule, ruleAudience, type NotificationEvent } from "./rules";
import { writeFeed, type NoticeKind } from "./feed";

/**
 * Web-push notifications (VAPID). Fan-out happens via the outbox so
 * pushes survive crashes and never block the triggering transaction.
 * Degrades to a no-op when VAPID keys are not configured.
 */

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  /**
   * Notifications sharing a tag replace each other on the device rather than
   * stacking — one per document view, however it arrives.
   */
  tag?: string;
  /**
   * Buttons on the notification itself, each opening its own URL. The service
   * worker draws them where the platform supports actions and falls back to a
   * plain tap on `url` where it does not.
   */
  actions?: Array<{ action: string; title: string; url: string }>;
  /** What the bell draws it as; read off `url` when not given (`feed.ts`). */
  kind?: NoticeKind;
}

interface PushOptions {
  /**
   * How long the push service may hold the message for a phone that is off.
   * web-push's default is four weeks, which is right for "3 tasks due today"
   * and wrong for "opened it just now": a phone switched back on tomorrow must
   * not be told something happened just now.
   */
  ttlSeconds?: number;
  /**
   * How hard the push service should try. `high` wakes a phone that is asleep;
   * the default holds a normal-priority message for a dozing Android device
   * until its next maintenance window.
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
  // Scope to the caller so a user can only delete their OWN subscription,
  // not another user's by guessing/replaying their endpoint URL.
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

/**
 * How many push subscriptions each user holds.
 *
 * A push subscription lives in the browser, so "push is configured" (VAPID keys
 * are set) and "this person will actually be notified" are different facts, and
 * Settings was showing the first while implying the second. Worse at the team
 * level: `notifyUsers` enqueues nothing for a user with no row, so the reminder
 * and digest jobs complete green while a rep silently receives none of it — the
 * colleagues who did grant permission get their pop-ups and hide the gap.
 *
 * One query for the whole team: the settings badge reads the caller's own entry
 * and the MCP tool reads all of them, rather than two shapes of the same fact.
 */
export async function pushSubscriptionCounts(db: DbOrTx): Promise<Map<string, number>> {
  const rows = await db
    .select({ userId: pushSubscriptions.userId, n: dsql<number>`count(*)::int` })
    .from(pushSubscriptions)
    .groupBy(pushSubscriptions.userId);
  return new Map(rows.map((r) => [r.userId, r.n]));
}

/**
 * Queue a push to specific users, the admins, or everyone, and put it in each
 * one's bell (`feed.ts`). Returns how many devices the push was queued for,
 * which a caller counting pop-ups may need to know; the bell has it either way.
 *
 * A disabled user is never a target, whichever way they were named: disabling
 * someone leaves their browser's subscription behind, and a person who has left
 * must not keep receiving the pipeline on their phone.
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

  // The bell's row, for everyone named, whether or not their browser takes
  // pushes. In a savepoint and best effort: a feed that cannot be written must
  // never undo the lead, the task or the move that raised the notice.
  try {
    await tx.transaction((sp) => writeFeed(sp, targets, payload));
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
 * Where a new-lead alert's own button leads: the person's switch, already open
 * (Settings, Account). A link and not a one-tap mute, because a tap on a
 * notification is a GET, and a GET must not change anything.
 */
export const NEW_LEAD_ALERTS_HREF = "/settings/account?alerts=new-leads";

/**
 * A lead arrived: tell whom its event's rule names (`notification_rules`, the
 * configuration plan's Day 4 PR 4: a new lead, a repeat enquiry or a partner's
 * referral; everyone out of the box) who has not switched these off for
 * themselves (Anselm), unless its channel is not one the team hears of
 * (`new_lead_alert_sources`, Corwin: a CSV import no longer buzzes once a
 * row). `ownerId` is the lead's, for a rule that tells the owner. Each carries
 * a button to the person's own switch.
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

/**
 * A rule's event happened to a record: tell whom the rule names (the owner
 * being `ownerId`'s). Nothing when the rule is off or tells nobody.
 */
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

/** One person's new-lead alerts, and whether the team's are on at all. */
export async function newLeadAlertsFor(db: DbOrTx, userId: string): Promise<{ newLeads: boolean; team: boolean }> {
  const [[row], settings] = await Promise.all([
    db.select({ on: users.newLeadAlerts }).from(users).where(eq(users.id, userId)).limit(1),
    getSettings(db),
  ]);
  return { newLeads: row?.on ?? true, team: settings.newLeadAlerts };
}

/** Switch a person's own new-lead alerts on or off, audited. Anyone may, for themselves only. */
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
