import { admittedByFeed } from "@/lib/access/feed";
import { sql } from "drizzle-orm";
import { pinnedPost } from "@codefox/shared/net/outbound.ts";
import { readerActor } from "@/lib/core/card/access";
import { listInbox } from "@/lib/core/inbox/inbox";
import { inQuietHours, wantsNotice } from "@/lib/core/preferences/keys";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { vetEgress } from "@/lib/inbound/egress";
import { enqueueJob } from "@/lib/jobs/service";
import { checkEndpoint, pushKeys } from "./config";
import { COALESCE_MS } from "./queue";
import { pushHeaders } from "./vapid";

/**
 * In one transaction: at most one push per record per five minutes (a closer one books a follow-up);
 * nothing in quiet hours, and nothing held is sent later; only entries unread, not yet pushed, of a kind
 * they want pushed and about a record they can read NOW, which are marked pushed. Outside it: one empty
 * push per device; one whose push service says it is gone (404, 410) is forgotten.
 * Nothing about the record travels in the push: the service worker asks /api/push/pending.
 */
export type PushOutcome = "off" | "no_devices" | "coalesced" | "quiet" | "nothing" | "pushed";

/** The push service's status, or null when it couldn't be reached. */
export type PushTransport = (target: { url: URL; headers: Record<string, string> }) => Promise<number | null>;

const viaEgress: PushTransport = async ({ url, headers }) => {
  try {
    const t = await vetEgress(url.toString(), { protocols: ["https:"] });
    return (await pinnedPost({ url: t.url, address: t.addresses[0]!.address, headers, body: "", timeoutMs: 10_000, timeoutLabel: "push", maxBytes: 2048 })).status;
  } catch {
    return null;
  }
};
const g = globalThis as unknown as { __sechuraPushTransport?: PushTransport };

/** Older entries are never pushed: a job that waited out an outage doesn't wake a phone about yesterday. */
const FRESH_MS = 3_600_000;
/** A device is forgotten after this many failed pushes in a row. */
export const MAX_FAILURES = 10;

export async function runPushJob(payload: Record<string, unknown>, now = new Date()): Promise<{ outcome: PushOutcome; devices: number; delivered: number }> {
  const p = payload.principalId, b = isUuid(payload.boardId) ? payload.boardId : null, r = payload.recordId ?? b;
  if (!isUuid(p) || !isUuid(r)) return { outcome: "nothing", devices: 0, delivered: 0 };
  const keys = pushKeys();
  if (!keys) return { outcome: "off", devices: 0, delivered: 0 };
  const decided = await withCommandTx(async (tx) => {
    const subs = await rows<{ id: Id; endpoint: string }>(tx, sql`SELECT id, endpoint FROM push_subscription WHERE principal_id = ${p} ORDER BY created_at, id`);
    if (!subs.length) return { outcome: "no_devices" as const };
    if (!b) await tx.execute(sql`
      INSERT INTO push_record_state (principal_id, record_id, last_pushed_at)
      SELECT ${p}, ri.id, to_timestamp(0) FROM record_index ri WHERE ri.id = ${r} ON CONFLICT DO NOTHING`);
    const st = b ? { last_pushed_at: new Date(0) } : await one<{ last_pushed_at: unknown }>(tx, sql`SELECT last_pushed_at FROM push_record_state WHERE principal_id = ${p} AND record_id = ${r} FOR UPDATE`);
    if (!st) return { outcome: "nothing" as const };
    const last = toDate(st.last_pushed_at)!.getTime();
    // A second's slack: the follow-up is booked for exactly `last + COALESCE_MS`.
    if (now.getTime() - last < COALESCE_MS - 1000) {
      const at = new Date(last + COALESCE_MS);
      await enqueueJob(tx, "push.send", { principalId: p, recordId: r }, { idempotencyKey: `push.send:${p}:${r}:after:${at.toISOString()}`, runAt: at });
      return { outcome: "coalesced" as const };
    }
    const ws = await one<{ workspace_id: Id }>(tx, sql`SELECT workspace_id FROM principal WHERE id = ${p}`);
    const who = ws ? await readerActor(tx, ws.workspace_id, p) : null;
    if (!who || who.principal.kind === "agent" || !await admittedByFeed(who.principal.id, who.principal.kind)) return { outcome: "nothing" as const };
    const prefs = await notificationPrefsOf(tx, p);
    if (inQuietHours(prefs?.quiet, now)) return { outcome: "quiet" as const };
    const page = await listInbox(tx, who, {
      state: "unread", limit: 50,
      where: sql`${b ? sql`n.board_id` : sql`n.record_id`} = ${r} AND n.pushed_at IS NULL AND n.created_at >= ${new Date(now.getTime() - FRESH_MS).toISOString()}::timestamptz
        AND (n.reminder_id IS NOT NULL OR COALESCE(n.actor_id, e.principal_id) <> ${p}::uuid)`,
    });
    const told = page.items.filter((i) => wantsNotice(prefs, i.kind, "push"));
    if (!told.length) return { outcome: "nothing" as const };
    await tx.execute(sql`UPDATE notification SET pushed_at = ${now.toISOString()}::timestamptz WHERE id = ANY(${`{${told.map((i) => i.id).join(",")}}`}::uuid[])`);
    await tx.execute(sql`UPDATE push_record_state SET last_pushed_at = ${now.toISOString()}::timestamptz WHERE principal_id = ${p} AND record_id = ${r}`);
    if (b) return { outcome: "pushed" as const, subs };
    const next = new Date(now.getTime() + COALESCE_MS);
    await enqueueJob(tx, "push.send", { principalId: p, recordId: r }, { idempotencyKey: `push.send:${p}:${r}:after:${next.toISOString()}`, runAt: next });
    return { outcome: "pushed" as const, subs };
  });
  if (decided.outcome !== "pushed") return { outcome: decided.outcome, devices: 0, delivered: 0 };
  const send = g.__sechuraPushTransport ?? viaEgress;
  let delivered = 0;
  for (const s of decided.subs) {
    let status: number | null = null;
    try {
      const url = checkEndpoint(s.endpoint);
      status = await send({ url, headers: pushHeaders(keys, url, now) });
    } catch {
      status = null;
    }
    const ok = status !== null && status >= 200 && status < 300;
    if (ok) delivered++;
    await withCommandTx(async (tx) => {
      if (ok) return void (await tx.execute(sql`UPDATE push_subscription SET failures = 0, last_sent_at = ${now.toISOString()}::timestamptz WHERE id = ${s.id} AND principal_id = ${p}`));
      if (status === 404 || status === 410) return void (await tx.execute(sql`DELETE FROM push_subscription WHERE id = ${s.id} AND principal_id = ${p}`));
      const f = await one<{ failures: number }>(tx, sql`UPDATE push_subscription SET failures = failures + 1 WHERE id = ${s.id} AND principal_id = ${p} RETURNING failures`);
      if (f && f.failures >= MAX_FAILURES) await tx.execute(sql`DELETE FROM push_subscription WHERE id = ${s.id} AND principal_id = ${p}`);
    });
  }
  return { outcome: "pushed", devices: decided.subs.length, delivered };
}
