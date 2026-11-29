import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { notifications, type NotificationKind } from "@/lib/db/schema/notifications";
import { newId } from "@/lib/ids";
import { describeAlert } from "@/lib/lead/alerts";

/**
 * The bell's writer (CC-31, migrations 0090 and 0093). Every Cape event is written by one function, `decide`'s `event`
 * (lib/engine/decide.ts), and it hands each one here inside the same transaction, so a notification commits or rolls
 * back with the change it reports. Six events reach the bell:
 *
 *  - `worklist.item_created`: a voicemail or missed call on the worklist, to every person (M1: every member sees the
 *    tenant's list);
 *  - `callback.due`: a personal callback to its owner, a team callback to every person;
 *  - `callback.reassigned`: callbacks a lead gave to one person, to that person (never to the lead who gave them);
 *  - `alert.raised`: to the team leads and admins, in the words of the lead's Alerts list (`describeAlert`);
 *  - `power.paused`: her power run paused itself for a reason not about her (a cap, the budget, the hours, Fennec, a
 *    call that could not be placed), to her;
 *  - `agent.forced_offline`: a lead took her offline, to her, with the lead's name and reason (never when she did it).
 *
 * A call list's import has no engine event: the worker's list pass calls `notify` directly, in the transaction that
 * marks the list ready or failed (lib/lists/process.ts), to the admin who uploaded it.
 *
 * A recipient is always an active person: never an agent principal, a deactivated account or an invitation not yet
 * taken up. While a row of the same kind and subject is unread it counts ("3 new voicemails") instead of a second row,
 * and moves back to the top.
 *
 * A failure here is logged and swallowed inside a savepoint: the bell must never cost a call its decision.
 */

type Recipients = SQL | string | null;
export type NotificationRow = { kind: NotificationKind; to: Recipients; subject?: string; actorName?: string | null; title?: string | null; detail?: string | null;
  tone?: "urgent" | "warning" | "info" | null; interactionId?: string | null };

const person = and(eq(users.kind, "person"), isNull(users.deactivatedAt), or(isNull(users.invitedAt), sql`${users.inviteAcceptedAt} IS NOT NULL`))!;
const everyone = sql`true`;
const leads = or(eq(users.role, "admin"), eq(users.teamLead, true))!;
const EVENTS = new Set(["worklist.item_created", "callback.due", "callback.reassigned", "alert.raised", "power.paused", "agent.forced_offline"]);
/** The pauses not about her: never `not_available` (she went away) or `no_lead_now` (the strip says so as she works). */
const SELF_PAUSES = new Set(["cap_reached", "budget_reached", "outside_hours", "fennec_unreachable", "not_placed"]);

async function nameOf(tx: Tx, userId: unknown): Promise<string | null> {
  if (typeof userId !== "string") return null;
  const [u] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId));
  return u ? (u.name || u.email) : null;
}

/** What one event puts in the bell, or null for the many it does not. */
export async function rowFor(tx: Tx, type: string, payload: Record<string, unknown>, interactionId: string | null): Promise<NotificationRow | null> {
  switch (type) {
    case "worklist.item_created":
      return payload.kind === "voicemail" || payload.kind === "missed" ? { kind: payload.kind, to: everyone } : null;
    case "callback.due": {
      const owner = payload.owner as { userId?: unknown } | "team" | undefined;
      if (owner === "team") return { kind: "team_callback_due", to: everyone };
      return typeof owner?.userId === "string" ? { kind: "callback_due", to: owner.userId } : null;
    }
    case "callback.reassigned": {
      const to = payload.to as { userId?: unknown } | "team" | undefined;
      if (to === "team" || typeof to?.userId !== "string" || to.userId === payload.byUserId) return null;
      return { kind: "callback_given", to: to.userId, subject: String(payload.byUserId ?? ""), actorName: await nameOf(tx, payload.byUserId) };
    }
    case "alert.raised": {
      const said = describeAlert(payload, await nameOf(tx, payload.userId));
      return { kind: "alert", to: leads, subject: String(payload.kind ?? "unknown"), title: said.title, detail: said.detail, tone: said.tone, interactionId };
    }
    case "power.paused":
      return typeof payload.userId === "string" && SELF_PAUSES.has(String(payload.reason))
        ? { kind: "power_paused", to: payload.userId, subject: String(payload.reason) } : null;
    case "agent.forced_offline":
      if (typeof payload.userId !== "string" || payload.userId === payload.byUserId) return null;
      return { kind: "taken_offline", to: payload.userId, subject: String(payload.byUserId ?? ""), actorName: await nameOf(tx, payload.byUserId),
        detail: typeof payload.reason === "string" ? payload.reason : null };
    default:
      return null;
  }
}

export async function notifyEvent(tx: Tx, type: string, payload: Record<string, unknown>, interactionId: string | null = null): Promise<void> {
  if (!EVENTS.has(type)) return;
  await write(tx, sp => rowFor(sp, type, payload, interactionId), { type });
}

/** One row that has no engine event behind it (a call list's import), written as `notifyEvent` writes. */
export const notify = (tx: Tx, row: NotificationRow): Promise<void> => write(tx, async () => row, { kind: row.kind });

async function write(tx: Tx, rowOf: (sp: Tx) => Promise<NotificationRow | null>, said: Record<string, string>): Promise<void> {
  try {
    await tx.transaction(async sp => {
      const row = await rowOf(sp);
      if (!row || row.to === null) return;
      const people = await sp.select({ id: users.id }).from(users)
        .where(and(person, typeof row.to === "string" ? eq(users.id, row.to) : row.to));
      if (!people.length) return;
      await sp.insert(notifications).values(people.map(p => ({ id: newId("ntf"), userId: p.id, kind: row.kind, subject: row.subject ?? "",
        actorName: row.actorName ?? null, title: row.title ?? null, detail: row.detail ?? null, tone: row.tone ?? null, interactionId: row.interactionId ?? null })))
        .onConflictDoUpdate({ target: [notifications.userId, notifications.kind, notifications.subject], targetWhere: sql`read_at IS NULL`,
          set: { count: sql`${notifications.count} + 1`, createdAt: sql`clock_timestamp()`, actorName: sql`excluded.actor_name`, title: sql`excluded.title`,
            detail: sql`excluded.detail`, tone: sql`excluded.tone`, interactionId: sql`excluded.interaction_id` } });
    });
  } catch (error) {
    console.error("notifications: write failed", { ...said, error: error instanceof Error ? error.message : String(error) });
  }
}
