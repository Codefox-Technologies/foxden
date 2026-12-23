import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { listInbox } from "@/lib/core/inbox/inbox";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import { inQuietHours, wantsNotice } from "@/lib/core/preferences/keys";
import { one, type Tx } from "@/lib/db/tx";
import { PUSH_TTL_S } from "./vapid";

export interface PushShown { tag: string; title: string; body: string; url: string }

// Checks the current session, device and record access again. Never put an actor, field value, update,
// automation message or private note on the lock screen.
export async function pendingPushes(tx: Tx, actor: Actor, endpoint: string, now = new Date()): Promise<PushShown[]> {
  const who = actor.principal.id;
  const device = await one<{ since: string }>(tx, sql`
    SELECT greatest(created_at, checked_at, ${new Date(now.getTime() - PUSH_TTL_S * 1000).toISOString()}::timestamptz)::text AS since
    FROM push_subscription WHERE principal_id = ${who} AND endpoint = ${endpoint} FOR UPDATE`);
  if (!device) return [];
  const prefs = await notificationPrefsOf(tx, who);
  const page = await listInbox(tx, actor, {
    state: "unread", limit: 50, where: sql`n.pushed_at > ${device.since}::timestamptz AND n.pushed_at <= ${now.toISOString()}::timestamptz`,
  });
  await tx.execute(sql`UPDATE push_subscription SET checked_at = ${now.toISOString()}::timestamptz WHERE principal_id = ${who} AND endpoint = ${endpoint}`);
  if (inQuietHours(prefs?.quiet, now)) return [];
  const shown = new Map<string, PushShown>();
  for (const i of page.items) {
    if (!wantsNotice(prefs, i.kind, "push")) continue;
    shown.set(i.href, { tag: `sechura-${i.recordId ?? i.href}`, title: i.title, body: i.kind === "shared" ? (i.message ? "You are now this board's owner" : "You were added to this board") : i.boardName ?? "Sechura", url: i.href });
  }
  return [...shown.values()];
}
