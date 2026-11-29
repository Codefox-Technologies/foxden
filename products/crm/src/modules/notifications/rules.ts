import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { notificationRules, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { AUDIENCES, LEAD_EVENTS, NOTIFICATION_EVENTS, type Audience, type NotificationEvent, type NotificationRule, type NotificationRuleChange } from "./events";

/**
 * Who is told what (the configuration plan, Day 4 PR 4: INT-01,
 * PART-14, PROC-17, PROC-12). Each automatic behaviour that tells somebody, or
 * moves a record on its own, is a row of `notification_rules` (migration 0176,
 * which wrote what every instance did): whether it happens at all (`enabled`),
 * who hears (`audience`) and how (`channel`). The bell or switch where each
 * behaviour shows edits its row, and so do `list_notification_rules` and
 * `set_notification_rule`.
 *
 * `enabled` is the behaviour and `audience` who hears of it: the missed-call
 * rescue switched off raises no task and no pop-up; its audience `nobody`
 * still raises the task, quietly. A person's own new-lead switch (#1779,
 * `users.new_lead_alerts`) stays theirs: it takes them off the three lead
 * events whatever the rule says.
 */
export { AUDIENCES, CHANNELS, LEAD_EVENTS, NOTIFICATION_EVENTS, type Audience, type NotificationEvent, type NotificationRule, type NotificationRuleChange } from "./events";

/** A switch only: it moves a lead on its own and tells nobody, so it takes no audience. */
const SWITCH_ONLY: ReadonlySet<NotificationEvent> = new Set(["outreach_move"]);

/** What each event did before it was a rule (migration 0176 wrote the same), for a database without its row. */
const DEFAULTS: Record<NotificationEvent, Omit<NotificationRule, "event">> = {
  new_lead: { audience: "everyone", channel: "push", enabled: true },
  repeat_enquiry: { audience: "everyone", channel: "push", enabled: true },
  referral: { audience: "everyone", channel: "push", enabled: true },
  partner_lead: { audience: "admins", channel: "push", enabled: true },
  missed_call: { audience: "everyone", channel: "push", enabled: true, windowDays: 7, escalateAt: 2 },
  outreach_move: { audience: "nobody", channel: "push", enabled: true },
};

const isNotificationEvent = (value: string): value is NotificationEvent =>
  (NOTIFICATION_EVENTS as readonly string[]).includes(value);

function ruleOf(event: NotificationEvent, row: typeof notificationRules.$inferSelect | undefined): NotificationRule {
  const base = DEFAULTS[event];
  if (!row) return { event, ...base };
  const params = row.params ?? {};
  const int = (value: unknown, fallback: number | undefined) => (Number.isInteger(value) ? (value as number) : fallback);
  return {
    event,
    audience: row.audience as Audience,
    channel: row.channel as NotificationRule["channel"],
    enabled: row.enabled,
    ...(event === "missed_call" ? { windowDays: int(params.windowDays, base.windowDays), escalateAt: int(params.escalateAt, base.escalateAt) } : {}),
  };
}

/** Every rule, in the events' order. */
export async function listNotificationRules(db: DbOrTx): Promise<NotificationRule[]> {
  const rows = await db.select().from(notificationRules);
  return NOTIFICATION_EVENTS.map((event) => ruleOf(event, rows.find((r) => r.event === event)));
}

/** One event's rule. */
export async function notificationRule(db: DbOrTx, event: NotificationEvent): Promise<NotificationRule> {
  const [row] = await db.select().from(notificationRules).where(eq(notificationRules.event, event)).limit(1);
  return ruleOf(event, row);
}

class NotificationRuleError extends Error {}


/** Change one rule, audited, in the caller's transaction. Admins only, at every call site. */
export async function setNotificationRule(tx: DbOrTx, actorUserId: string, change: NotificationRuleChange): Promise<NotificationRule> {
  const { event } = change;
  if (!isNotificationEvent(event)) throw new NotificationRuleError(`The events are ${NOTIFICATION_EVENTS.join(", ")}.`);
  const before = await notificationRule(tx, event);
  if (change.audience !== undefined) {
    if (!(AUDIENCES as readonly string[]).includes(change.audience)) throw new NotificationRuleError(`Who hears is ${AUDIENCES.join(", ")}.`);
    if (SWITCH_ONLY.has(event) && change.audience !== "nobody") {
      throw new NotificationRuleError(`${event} moves a lead on its own and tells nobody: switch it on or off with enabled.`);
    }
  }
  if (change.channel !== undefined && change.channel !== "push") {
    throw new NotificationRuleError(`${event} is sent as a push notification; ${change.channel} is not a channel it can use yet.`);
  }
  if ((change.windowDays !== undefined || change.escalateAt !== undefined) && event !== "missed_call") {
    throw new NotificationRuleError("Only missed_call takes windowDays and escalateAt.");
  }
  const whole = (value: number | undefined, min: number, max: number, what: string) => {
    if (value !== undefined && !(Number.isInteger(value) && value >= min && value <= max)) {
      throw new NotificationRuleError(`${what} is a whole number from ${min} to ${max}.`);
    }
  };
  whole(change.windowDays, 1, 90, "windowDays (how many days back a caller's attempts count)");
  whole(change.escalateAt, 2, 20, "escalateAt (the attempt at which the call-back turns urgent)");

  const after: NotificationRule = {
    ...before,
    ...(change.audience !== undefined ? { audience: change.audience as Audience } : {}),
    ...(change.enabled !== undefined ? { enabled: change.enabled } : {}),
    ...(change.windowDays !== undefined ? { windowDays: change.windowDays } : {}),
    ...(change.escalateAt !== undefined ? { escalateAt: change.escalateAt } : {}),
  };
  const values = {
    audience: after.audience,
    channel: after.channel,
    enabled: after.enabled,
    params: event === "missed_call" ? { windowDays: after.windowDays, escalateAt: after.escalateAt } : {},
    updatedAt: new Date(),
    updatedBy: actorUserId,
  };
  await tx.insert(notificationRules).values({ event, ...values }).onConflictDoUpdate({ target: notificationRules.event, set: values });
  await writeAudit(tx, {
    actorUserId,
    action: "notification_rule.changed",
    entityType: "notification_rule",
    entityId: event,
    before: { ...before },
    after: { ...after },
  });
  return after;
}

/**
 * The people a rule tells, before anyone's own switch: active people only. The
 * owner when the record has one, else the admins, so an unowned record is
 * never heard by nobody because of whose it is not.
 */
export async function ruleAudience(db: DbOrTx, rule: NotificationRule, ownerId?: string | null): Promise<string[]> {
  if (!rule.enabled || rule.audience === "nobody") return [];
  const active = isNull(users.disabledAt);
  const who =
    rule.audience === "everyone"
      ? active
      : rule.audience === "owner" && ownerId
        ? and(active, eq(users.id, ownerId))
        : and(active, eq(users.role, "admin"));
  const people = await db.select({ id: users.id, newLeadAlerts: users.newLeadAlerts }).from(users).where(who);
  // A person's own new-lead switch (#1779) takes them off the lead events whatever the rule says.
  return people.filter((p) => !LEAD_EVENTS.includes(rule.event) || p.newLeadAlerts).map((p) => p.id);
}
