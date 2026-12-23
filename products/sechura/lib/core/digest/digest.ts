import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { sql } from "drizzle-orm";
import { admittedByFeed } from "@/lib/access/feed";
import { readerActor } from "@/lib/core/card/access";
import { sendMail } from "@/lib/email/transport";
import { env } from "@/lib/config/env";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { PRODUCT_NAME } from "@/lib/product";
import { DomainError } from "../errors";
import { listInbox, type InboxItem } from "../inbox/inbox";
import { changeNotices, type ChangeNotice } from "../inbox/changes";
import { changeWords, noticeWords } from "../inbox/words";
import { addDays, myWorkItems, type MyWorkItem } from "../mywork/my-work";
import { todayIn } from "../query/list";
import type { Id } from "../types";
import { DEFAULT_WEEK_START, isWeekStart, startOfWeek, WEEKDAY_NAMES, type WeekStart } from "../workspace/clock";
import { notificationPrefsOf } from "../preferences/store";
import { NOTIFICATION_KINDS, wantsNotice } from "../preferences/keys";
import { dueLabel } from "@/lib/ui/home-view";

/**
 * Built at SEND time, as the recipient, from the same reads the app uses, so a record they lost access to
 * is simply not in it. Deactivated people, clients and automations get none; an empty digest isn't sent.
 * Each (person, frequency, period) is claimed once in `digest_delivery`, so re-running a period is a
 * no-op. At most once: a claim left in `sending` by a crash is not retried.
 */
export type DigestFrequency = "daily" | "weekly";
export type DigestPreference = "off" | DigestFrequency;
export const DEFAULT_DIGEST: DigestPreference = "daily";
export const DIGEST_LIST_MAX = 20;

export interface Digest {
  to: string; name: string; frequency: DigestFrequency;
  notifications: InboxItem[]; moreNotifications: boolean;
  /** Waiting for this person's yes, asked for since the last digest and not read yet. */
  changes: ChangeNotice[];
  due: MyWorkItem[]; moreDue: boolean;
  today: string;
  subject: string; text: string; html: string;
}

/**
 * In the workspace's timezone: a date, or an ISO (Monday) week. A week starting on another day is named by
 * its first day, so a workspace that changes its week start never matches an old claim by accident.
 */
export function periodKey(frequency: DigestFrequency, timezone: string, now: Date, weekStart: WeekStart = DEFAULT_WEEK_START): string {
  const today = todayIn(timezone, now);
  if (frequency === "daily") return today;
  if (weekStart !== "mon") return `week-${startOfWeek(today, weekStart)}`;
  const d = new Date(`${today}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow + 3); // the Thursday of this ISO week
  const year = d.getUTCFullYear();
  const week = Math.floor((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Workspace time. */
export const DIGEST_HOUR = 6;
/** The longest span one digest reaches back, however long ago the last one went. */
export const DIGEST_MAX_LOOKBACK_MS = 7 * 86_400_000;

/**
 * The upper bound of the person's previous digest of this frequency (failed ones delivered nothing), so a
 * late or skipped run never drops what came in between. The first reaches back one period, never past
 * DIGEST_MAX_LOOKBACK_MS.
 */
export async function digestSince(tx: Tx, principalId: Id, frequency: DigestFrequency, now: Date): Promise<Date> {
  const r = await one<{ at: Date | string | null }>(tx, sql`
    SELECT max(created_at) AS at FROM digest_delivery
    WHERE principal_id = ${principalId} AND frequency = ${frequency} AND status IN ('sent','empty') AND created_at < ${now.toISOString()}::timestamptz`);
  const floor = now.getTime() - DIGEST_MAX_LOOKBACK_MS;
  if (!r?.at) return new Date(Math.max(floor, now.getTime() - (frequency === "daily" ? 1 : 7) * 86_400_000));
  return new Date(Math.max(floor, new Date(r.at).getTime()));
}

/**
 * Null: nobody to send to, or nothing in it. Run inside `withReadSnapshot`: access is judged as of this
 * snapshot.
 */
export async function buildDigest(tx: Tx, principalId: Id, frequency: DigestFrequency, now = new Date()): Promise<Digest | null> {
  const p = await one<{ workspace_id: Id; email: string | null; name: string; kind: string }>(tx, sql`
    SELECT workspace_id, email, name, kind FROM principal WHERE id = ${principalId}`);
  if (!p?.email || (p.kind !== "member" && p.kind !== "guest")) return null;
  const actor = await readerActor(tx, p.workspace_id, principalId);
  // Somebody Admin suspended may still be active here (a guest always is): no email.
  if (!actor || !(await admittedByFeed(principalId, p.kind))) return null;
  const since = await digestSince(tx, principalId, frequency, now);

  // Absent: every kind.
  const prefs = await notificationPrefsOf(tx, principalId);
  const kinds = NOTIFICATION_KINDS.filter((kind) => wantsNotice(prefs, kind, "email"));
  const inbox = await listInbox(tx, actor, { state: "unread", limit: DIGEST_LIST_MAX, digest: { since, until: now, kinds } });
  const notifications = inbox.items;
  const changes = kinds.includes("approval") ? (await changeNotices(tx, actor)).filter((c) => !c.read && c.at > since && c.at <= now) : [];
  const ws = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${p.workspace_id}`);
  const today = todayIn(ws?.timezone ?? "Europe/London", now);
  const dueBy = addDays(today, frequency === "daily" ? 1 : 7);
  const work = await myWorkItems(tx, actor, { now, dueBy, perType: DIGEST_LIST_MAX });
  if (!notifications.length && !changes.length && !work.items.length) return null;

  const due = work.items.slice(0, DIGEST_LIST_MAX);
  const base = { to: p.email, name: p.name, frequency, notifications, moreNotifications: inbox.nextBefore !== null, changes,
    due, moreDue: work.truncated || work.items.length > due.length, today };
  return { ...base, ...render(base) };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function render(d: Omit<Digest, "subject" | "text" | "html">): { subject: string; text: string; html: string } {
  const base = env().BASE_URL;
  const overdue = d.due.filter((i) => i.due && i.due < d.today).length;
  const updates = d.notifications.length + d.changes.length;
  const counts = [
    updates ? `${updates}${d.moreNotifications ? "+" : ""} update${updates === 1 ? "" : "s"}` : "",
    d.due.length ? `${d.due.length}${d.moreDue ? "+" : ""} due${overdue ? ` (${overdue} overdue)` : ""}` : "",
  ].filter(Boolean).join(", ");
  const subject = `${PRODUCT_NAME} ${d.frequency} digest: ${counts}`;
  const link = (id: Id) => `${base}/records/${id}`;
  const noteLink = (n: InboxItem) => `${base}${n.href}`;
  // One line per item, whatever a title holds.
  const line = (t: string) => t.replace(/[\r\n\t\v\f\u0085\u2028\u2029]+/g, " ");
  const dueLine = (i: MyWorkItem) => `${i.displayId} ${line(i.title)}${i.due ? ` · due ${dueLabel(i.due, d.today).replace(/^(Today|Tomorrow|Yesterday)$/, (w) => w.toLowerCase())}${i.due < d.today ? " (overdue)" : ""}` : ""}${i.stage ? ` · ${line(i.stage.label)}` : ""}`;
  const noteLine = (n: InboxItem) => `${`${n.displayId} ${line(n.title)}`.trim()}: ${line(noticeWords(n))}`;

  const changeLine = (c: ChangeNotice) => `${line(c.summary)}: ${line(changeWords(c.proposer))}`;
  const changeLink = (c: ChangeNotice) => `${base}/settings/changes#proposal-${c.id}`;

  const text = [
    `Hi ${line(d.name)},`, "",
    ...(updates ? ["Updates for you:", ...d.changes.map((c) => `- ${changeLine(c)}  ${changeLink(c)}`), ...d.notifications.map((n) => `- ${noteLine(n)}  ${noteLink(n)}`),
      ...(d.moreNotifications ? [`  More in Sechura, under the bell: ${base}/`] : []), ""] : []),
    ...(d.due.length ? [d.frequency === "daily" ? "Due by tomorrow:" : "Due this coming week:", ...d.due.map((i) => `- ${dueLine(i)}  ${link(i.recordId)}`),
      ...(d.moreDue ? [`  More on Home: ${base}/`] : []), ""] : []),
    `Change how often you get this: ${base}/settings/notifications`,
  ].join("\n");

  const li = (href: string, s: string) => `<li style="margin:4px 0"><a href="${esc(href)}">${esc(s)}</a></li>`;
  const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#1c1c1c">
<p>Hi ${esc(d.name)},</p>
${updates ? `<h3 style="font-size:15px">Updates for you</h3><ul>${d.changes.map((c) => li(changeLink(c), changeLine(c))).join("")}${d.notifications.map((n) => li(noteLink(n), noteLine(n))).join("")}</ul>${d.moreNotifications ? `<p><a href="${esc(base)}/">More in Sechura, under the bell</a></p>` : ""}` : ""}
${d.due.length ? `<h3 style="font-size:15px">${d.frequency === "daily" ? "Due by tomorrow" : "Due this coming week"}</h3><ul>${d.due.map((i) => li(link(i.recordId), dueLine(i))).join("")}</ul>${d.moreDue ? `<p><a href="${esc(base)}/">More on Home</a></p>` : ""}` : ""}
<p style="color:#666;font-size:12px"><a href="${esc(base)}/settings/notifications">Change how often you get this</a></p>
</div>`;
  return { subject, text, html };
}

export async function digestPreference(tx: Tx, principalId: Id): Promise<DigestPreference> {
  const r = await one<{ frequency: DigestPreference }>(tx, sql`SELECT frequency FROM digest_preference WHERE principal_id = ${principalId}`);
  return r?.frequency ?? DEFAULT_DIGEST;
}

/** Run inside `withCommandTx`. */
export async function setDigestPreference(tx: Tx, actor: { principal: { id: Id; workspaceId: Id } }, frequency: unknown): Promise<DigestPreference> {
  if (frequency !== "off" && frequency !== "daily" && frequency !== "weekly") throw new DomainError("validation", "Pick off, daily or weekly.");
  await tx.execute(sql`
    INSERT INTO digest_preference (principal_id, workspace_id, frequency) VALUES (${actor.principal.id}, ${actor.principal.workspaceId}, ${frequency})
    ON CONFLICT (principal_id) DO UPDATE SET frequency = EXCLUDED.frequency, updated_at = now()`);
  return frequency;
}

/** The local hour the person's digest goes out (null: DIGEST_HOUR). */
export async function digestHour(tx: Tx, principalId: Id): Promise<number | null> {
  return (await one<{ hour: number | null }>(tx, sql`SELECT hour FROM digest_preference WHERE principal_id = ${principalId}`))?.hour ?? null;
}

/** 0 to 23, or null for DIGEST_HOUR. Run inside `withCommandTx`. */
export async function setDigestHour(tx: Tx, actor: { principal: { id: Id; workspaceId: Id } }, hour: unknown): Promise<number | null> {
  if (hour !== null && (typeof hour !== "number" || !Number.isInteger(hour) || hour < 0 || hour > 23)) throw new DomainError("validation", "Pick an hour from 0 to 23.");
  await tx.execute(sql`
    INSERT INTO digest_preference (principal_id, workspace_id, frequency, hour) VALUES (${actor.principal.id}, ${actor.principal.workspaceId}, ${DEFAULT_DIGEST}, ${hour})
    ON CONFLICT (principal_id) DO UPDATE SET hour = EXCLUDED.hour, updated_at = now()`);
  return hour as number | null;
}

export type DeliveryOutcome = "sent" | "empty" | "already" | "failed";

/** Built after the claim, in a fresh snapshot, so access is judged at send time. */
export async function deliverDigest(principalId: Id, frequency: DigestFrequency, now = new Date()): Promise<DeliveryOutcome> {
  const claimId = await withCommandTx(async (tx) => {
    const p = await one<{ workspace_id: Id; timezone: string; week_start: string }>(tx, sql`
      SELECT p.workspace_id, w.timezone, w.week_start FROM principal p JOIN workspace w ON w.id = p.workspace_id WHERE p.id = ${principalId}`);
    if (!p) return null;
    const ws = isWeekStart(p.week_start) ? p.week_start : DEFAULT_WEEK_START;
    const r = await one<{ id: Id }>(tx, sql`
      INSERT INTO digest_delivery (id, workspace_id, principal_id, frequency, period_key, status, created_at)
      VALUES (${newId()}, ${p.workspace_id}, ${principalId}, ${frequency}, ${periodKey(frequency, p.timezone, now, ws)}, 'sending', ${now.toISOString()}::timestamptz)
      ON CONFLICT (principal_id, frequency, period_key) DO NOTHING RETURNING id`);
    return r?.id ?? null;
  });
  if (!claimId) return "already";
  const finish = (status: "sent" | "empty" | "failed", items: number, error: string | null = null) => withCommandTx((tx) => tx.execute(sql`
    UPDATE digest_delivery SET status = ${status}, items = ${items}, error = ${error}, finished_at = now() WHERE id = ${claimId}`));
  let digest: Digest | null;
  try {
    digest = await withReadSnapshot((tx) => buildDigest(tx, principalId, frequency, now));
  } catch (e) {
    await finish("failed", 0, String((e as Error)?.message ?? e).slice(0, 500));
    return "failed";
  }
  if (!digest) {
    await finish("empty", 0);
    return "empty";
  }
  try {
    const result = await sendMail({ to: digest.to, subject: digest.subject, text: digest.text, html: digest.html, emailType: `digest_${frequency}` });
    if (!result.sent) {
      await finish("failed", 0, MAIL_OFF_COPY);
      return "failed";
    }
  } catch (e) {
    await finish("failed", 0, String((e as Error)?.message ?? e).slice(0, 500));
    return "failed";
  }
  await finish("sent", digest.notifications.length + digest.due.length);
  return "sent";
}

/** Daily: once the local hour reaches `at`. Weekly: from `at` on the week's first day. */
export function digestDue(frequency: DigestFrequency, timezone: string, now: Date, at: number = DIGEST_HOUR, weekStart: WeekStart = DEFAULT_WEEK_START): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23", weekday: "long" })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour);
  if (frequency === "daily") return hour >= at;
  return parts.weekday !== WEEKDAY_NAMES[weekStart] || hour >= at;
}

/** Hourly. Re-running is a no-op per period. */
export async function runDueDigests(now = new Date()): Promise<Record<DeliveryOutcome, number>> {
  const people = await withReadSnapshot((tx) => rows<{ id: Id; frequency: DigestFrequency; hour: number | null; timezone: string; week_start: string }>(tx, sql`
    SELECT p.id, COALESCE(d.frequency, ${DEFAULT_DIGEST}) AS frequency, d.hour, w.timezone, w.week_start
    FROM principal p JOIN workspace w ON w.id = p.workspace_id LEFT JOIN digest_preference d ON d.principal_id = p.id
    WHERE p.kind IN ('member','guest') AND p.deactivated_at IS NULL AND p.email IS NOT NULL
      AND COALESCE(d.frequency, ${DEFAULT_DIGEST}) <> 'off'
    ORDER BY p.id`));
  const out: Record<DeliveryOutcome, number> = { sent: 0, empty: 0, already: 0, failed: 0 };
  for (const p of people) {
    if (!digestDue(p.frequency, p.timezone, now, p.hour ?? DIGEST_HOUR, isWeekStart(p.week_start) ? p.week_start : DEFAULT_WEEK_START)) continue;
    out[await deliverDigest(p.id, p.frequency, now)]++;
  }
  return out;
}
