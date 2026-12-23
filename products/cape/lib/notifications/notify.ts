import { and, eq, isNull, or, sql, type SQL } from "drizzle-orm";
import type { NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import type { Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { POWER_REASON_WORDS, type PowerReason } from "@/lib/campaigns/power";
import { describeAlert } from "@/lib/lead/alerts";
import { conn, inbox, TOPIC_OF_KIND, type NotificationKind } from "./inbox";

/**
 * Runs inside the event's transaction, so a notice commits or rolls back with the change it reports. A recipient is
 * always an active person. A failure is logged and swallowed inside a savepoint: the bell must never cost a call its
 * decision.
 */

type Recipients = SQL | string | null;
export type NotificationRow = { kind: NotificationKind; to: Recipients; subject?: string; actorName?: string | null; title?: string | null; detail?: string | null;
  tone?: "urgent" | "warning" | "info" | null };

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
export async function rowFor(tx: Tx, type: string, payload: Record<string, unknown>): Promise<NotificationRow | null> {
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
      return { kind: "alert", to: leads, subject: String(payload.kind ?? "unknown"), title: said.title, detail: said.detail, tone: said.tone };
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

const many = (n: number, one: string, more: string) => (n === 1 ? one : more.replace("#", String(n)));

function words(row: NotificationRow, n: number): { title: string; body: string | null; href: string; tone: NoticeTone } {
  switch (row.kind) {
    case "voicemail":
      return { title: many(n, "A new voicemail is waiting in Follow-ups", "# new voicemails are waiting in Follow-ups"), body: null, href: "/worklist?tab=voicemail", tone: "accent" };
    case "missed":
      return { title: many(n, "A missed call is waiting in Follow-ups", "# missed calls are waiting in Follow-ups"), body: null, href: "/worklist?tab=missed", tone: "accent" };
    case "callback_due":
      return { title: many(n, "Your callback is due", "# of your callbacks are due"), body: null, href: "/worklist?tab=callbacks", tone: "warning" };
    case "team_callback_due":
      return { title: many(n, "A team callback is due", "# team callbacks are due"), body: many(n, "Anyone on the team can call it.", "Anyone on the team can call them."), href: "/worklist?tab=callbacks", tone: "accent" };
    case "callback_given":
      return { title: `${row.actorName ?? "A lead"} ${many(n, "gave you a callback", "gave you # callbacks")}`, body: null, href: "/worklist?tab=callbacks", tone: "accent" };
    case "alert":
      return { title: row.title ?? "Alert", body: n > 1 ? `${row.detail ? `${row.detail} ` : ""}(${n} times)` : (row.detail ?? null), href: "/lead",
        tone: row.tone === "urgent" ? "danger" : row.tone === "warning" ? "warning" : "neutral" };
    case "list_ready":
      return { title: `“${row.title ?? "Your list"}” is ready to call`, body: "Its report shows every row it kept or set aside.", href: "/outreach", tone: "success" };
    case "list_failed":
      return { title: `“${row.title ?? "Your list"}” couldn’t be imported`, body: row.detail ?? null, href: "/outreach", tone: "danger" };
    case "power_paused":
      return { title: many(n, "Auto-dial paused", "Auto-dial paused # times"), body: POWER_REASON_WORDS[row.subject as PowerReason] ?? null, href: "/outreach", tone: "warning" };
    case "taken_offline":
      return { title: `${row.actorName ?? "A lead"} took you offline`, body: row.detail ?? null, href: "/console", tone: "warning" };
  }
}

export async function notifyEvent(tx: Tx, type: string, payload: Record<string, unknown>): Promise<void> {
  if (!EVENTS.has(type)) return;
  await write(tx, sp => rowFor(sp, type, payload), { type });
}

export const notify = (tx: Tx, row: NotificationRow): Promise<void> => write(tx, async () => row, { kind: row.kind });

async function write(tx: Tx, rowOf: (sp: Tx) => Promise<NotificationRow | null>, said: Record<string, string>): Promise<void> {
  try {
    await tx.transaction(async sp => {
      const row = await rowOf(sp);
      if (!row || row.to === null) return;
      const people = await sp.select({ id: users.id }).from(users)
        .where(and(person, typeof row.to === "string" ? eq(users.id, row.to) : row.to));
      if (!people.length) return;
      const run = conn(sp), key = `${row.kind}:${row.subject ?? ""}`;
      // Each person's unread notice of this key has its own count, so people are told in groups that share the next one.
      const unread = await run(`SELECT user_id AS "userId", count FROM inbox_notices WHERE group_key = ? AND read_at IS NULL AND user_id IN (SELECT jsonb_array_elements_text(?::text::jsonb))`,
        [key, JSON.stringify(people.map(p => p.id))]);
      const had = new Map(unread.map(r => [String(r.userId), Number(r.count)]));
      const next = new Map<number, string[]>();
      for (const { id } of people) { const n = (had.get(id) ?? 0) + 1; next.set(n, [...(next.get(n) ?? []), id]); }
      for (const [n, to] of next) {
        const w = words(row, n);
        await inbox.notify(run, { to, topic: TOPIC_OF_KIND[row.kind], groupKey: key, title: w.title, body: w.body, href: w.href, tone: w.tone, actorName: row.actorName });
      }
    });
  } catch (error) {
    console.error("notifications: write failed", { ...said, error: error instanceof Error ? error.message : String(error) });
  }
}
