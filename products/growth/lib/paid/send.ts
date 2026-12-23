import { and, eq, inArray, sql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { Db } from "@/lib/db/client";
import { adAccounts, adConversionEvents, adConversionSends, type ConversionEventKind, type ReleasedConversion } from "@/lib/db/schema";
import { tellManagers } from "@/lib/notifications/tell";
import { breakConnection, openAccount } from "./accounts";
import { replanSends } from "./collect";
import { hashEmail, regionOf } from "./hash";
import { clickFor, conversionReach, factsFor } from "./match";
import { adapterFor } from "./platforms";
import { CONVERSION_BATCH, LIMITS } from "./platforms/limits";
import { isAdPlatformError, type EventAnswer, type OutEvent } from "./platforms/types";
import { CONVERSION_REFUSE } from "./words";

/**
 * Each due send is decided once more (a no since, a window passed), and carries Growth's id for the event at that
 * account, so a send retried after a crash is one event there. A send is marked sent only from the platform's
 * acceptance. A correction goes only where the platform takes one, and only for an event it was sent.
 */

const MAX_ATTEMPTS = 4;
/** Never less than the platform's Retry-After. */
export const SEND_RETRY: RetryPolicy = { baseMs: 15 * 60_000, honourRetryAfter: true };
const CLAIM_MS = 10 * 60_000;
const CHECK_MS = 15 * 60_000;
/**
 * Events read back in one run, one GET each: well inside Zernio's lowest workspace budget (60 a minute, shared with
 * social posting), and a run that never holds the worker long. The rest are read in the next runs.
 */
const READ_BACK_PER_RUN = 20;
/** Read back this many times (about six hours at CHECK_MS) without Zernio settling it: Failed, with Send again. */
const MAX_CHECKS = 24;

/** Growth's id for an event at one ad account: the platform's de-duplication key, the same on every repeat. */
export const sentIdOf = (eventId: string, accountId: string) => `${eventId}.${accountId}`;

interface DueRow {
  event_id: string;
  state: "due" | "waiting" | "checking";
  conversion_id: string;
  kind: ConversionEventKind;
  occurrence: number;
  source_ref: string;
  contact_id: string | null;
  happened_at: string | Date;
  value_minor: number | null;
  currency: string | null;
  page_url: string | null;
  attempts: number;
  released: ReleasedConversion;
  source: string;
  email: string | null;
  country: string | null;
  named_yes: boolean | null;
}

/**
 * Two send jobs never work on the same rows: a claim lasts `CLAIM_MS`, ends when a row settles, and lapses for a job
 * that died.
 */
async function claimDue(db: Db, accountId: string, now: Date, limit: number): Promise<{ ids: string[]; until: Date }> {
  const until = new Date(now.getTime() + CLAIM_MS);
  const at = now.toISOString();
  const rows = (await db.execute(sql`
    WITH due AS (
      SELECT s.event_id FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id JOIN ad_conversions v ON v.id = e.conversion_id
      WHERE s.account_id = ${accountId} AND v.state = 'live'
        AND (s.state = 'due' OR (s.state IN ('waiting', 'checking') AND s.send_after <= ${at}::timestamptz))
        AND (s.claimed_until IS NULL OR s.claimed_until < ${at}::timestamptz)
      ORDER BY e.happened_at, s.event_id LIMIT ${limit}
      FOR UPDATE OF s SKIP LOCKED)
    UPDATE ad_conversion_sends s SET claimed_until = ${until.toISOString()}::timestamptz FROM due
    WHERE s.event_id = due.event_id AND s.account_id = ${accountId}
    RETURNING s.event_id`)) as unknown as Array<{ event_id: string }>;
  return { ids: rows.map((r) => r.event_id), until };
}

async function dueFor(db: Db, accountId: string, platformNamed: string, ids: readonly string[]): Promise<DueRow[]> {
  if (!ids.length) return [];
  return (await db.execute(sql`
    SELECT s.event_id, s.state, e.conversion_id, e.kind, e.occurrence, e.source_ref, e.contact_id, e.happened_at, e.value_minor, e.currency, e.page_url, s.attempts,
      v.released, v.source, c.normalized_email AS email, c.attributes->>'country' AS country,
      (ap.answer = 'yes' AND ap.named @> ARRAY[${platformNamed}]::text[]) AS named_yes
    FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id JOIN ad_conversions v ON v.id = e.conversion_id
    LEFT JOIN contacts c ON c.id = e.contact_id LEFT JOIN ad_permissions ap ON ap.contact_id = c.id
    WHERE s.account_id = ${accountId} AND s.event_id IN ${ids} AND s.state IN ('due', 'waiting', 'checking')
    ORDER BY e.happened_at, s.event_id`)) as unknown as DueRow[];
}

async function settle(db: Db, eventId: string, accountId: string, a: EventAnswer, attempts: number, now: Date, retryAfterSeconds: number | null = null): Promise<void> {
  const where = and(eq(adConversionSends.eventId, eventId), eq(adConversionSends.accountId, accountId));
  const done = { attempts: attempts + 1, claimedUntil: null };
  if (a.state === "sent") await db.update(adConversionSends).set({ state: "sent", sentAt: now, platformDetail: null, ...done }).where(where);
  else if (a.state === "refused") await db.update(adConversionSends).set({ state: "refused", platformDetail: a.detail, ...done }).where(where);
  else if (a.state === "dropped") await db.update(adConversionSends).set({ state: "not_sent", reason: "dropped", platformDetail: a.detail, ...done }).where(where);
  else if (a.state === "pending" && attempts + 1 >= MAX_CHECKS) await db.update(adConversionSends).set({ state: "failed", sendAfter: null, platformDetail: "Zernio never settled it. Send again asks it once more (a place keeps one of each id).", ...done }).where(where);
  else if (a.state === "pending") await db.update(adConversionSends).set({ state: "checking", sendAfter: new Date(now.getTime() + CHECK_MS), platformDetail: a.detail, ...done }).where(where);
  else {
    const last = attempts + 1 >= MAX_ATTEMPTS;
    await db
      .update(adConversionSends)
      .set({ state: last ? "failed" : "waiting", sendAfter: last ? null : new Date(now.getTime() + retryDelayMs(SEND_RETRY, attempts + 1, { retryAfterMs: (retryAfterSeconds ?? 0) * 1000 })), platformDetail: a.detail, ...done })
      .where(where);
  }
}

export async function sendConversions(db: Db, accountId: string, now: Date = new Date()): Promise<{ sent: number; refused: number; failed: number }> {
  const out = { sent: 0, refused: 0, failed: 0 };
  const opened = await openAccount(db, accountId);
  // A refused key or an account that needs a look sends nothing: its sends stay due and go once it is fixed.
  if ("error" in opened || opened.connection.state !== "connected" || opened.row.state === "broken") return out;
  const named = { google: "google_ads", meta: "meta_ads", linkedin: "linkedin_ads", microsoft: "microsoft_ads" }[opened.account.platform];
  // Decided once more just before it goes: a no since the plan, a window passed, a destination taken away.
  const conversions = (await db.execute(sql`
    SELECT DISTINCT e.conversion_id FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id
    WHERE s.account_id = ${accountId} AND s.state IN ('due', 'waiting')`)) as unknown as Array<{ conversion_id: string }>;
  for (const c of conversions) await replanSends(db, c.conversion_id, now, { accountId });
  const claim = await claimDue(db, accountId, now, CONVERSION_BATCH * 5);
  try {
    await sendClaimed(db, opened, accountId, named, claim.ids, out, now);
  } finally {
    // What was claimed and not settled (a destination taken away meanwhile, a throw) is let go at once.
    if (claim.ids.length) await db.execute(sql`UPDATE ad_conversion_sends SET claimed_until = NULL WHERE account_id = ${accountId} AND event_id IN ${claim.ids} AND claimed_until = ${claim.until.toISOString()}::timestamptz`);
  }
  return out;
}

async function sendClaimed(db: Db, opened: Extract<Awaited<ReturnType<typeof openAccount>>, { conn: unknown }>, accountId: string, named: string, ids: readonly string[], out: { sent: number; refused: number; failed: number }, now: Date): Promise<void> {
  const { conn, account } = opened;
  const platform = adapterFor(conn.platform)!;
  const rows = await dueFor(db, accountId, named, ids);
  const readBack = { count: 0 };
  const byConversion = new Map<string, DueRow[]>();
  for (const r of rows) byConversion.set(r.conversion_id, [...(byConversion.get(r.conversion_id) ?? []), r]);
  for (const [, list] of byConversion) {
    const released = list[0]!.released;
    const dest = released.destinations.find((d) => d.accountId === accountId);
    if (!dest) continue;
    // Events Zernio was retrying are read back, never sent again (a route that cannot read back sends them again: the
    // place keeps one of each id).
    // At most READ_BACK_PER_RUN a run (one GET each), each settled as its answer arrives; the rest wait their turn.
    const checking = platform.readEvents ? list.filter((r) => r.state === "checking") : [];
    for (const [n, r] of checking.slice(0, Math.max(0, READ_BACK_PER_RUN - readBack.count)).entries()) {
      try {
        const [a] = await platform.readEvents!(conn, account, dest.target, [sentIdOf(r.event_id, accountId)], now);
        await settle(db, r.event_id, accountId, a ?? { id: r.event_id, state: "pending", detail: null }, r.attempts, now);
        readBack.count += 1;
      } catch (err) {
        if (!isAdPlatformError(err)) throw err;
        // Refused for now (a 429): what was settled stays; this one and the rest wait the service's Retry-After, and
        // nothing more goes to this account in this run.
        const later = new Date(now.getTime() + Math.max(CHECK_MS, (err.retryAfterSeconds ?? 0) * 1000));
        const waiting = checking.slice(n).map((x) => x.event_id);
        await db.update(adConversionSends).set({ sendAfter: later, claimedUntil: null }).where(and(eq(adConversionSends.accountId, accountId), inArray(adConversionSends.eventId, waiting)));
        return;
      }
    }
    const corrections = list.filter((r) => r.kind !== "happened" && !checking.includes(r));
    const happened = list.filter((r) => r.kind === "happened" && !checking.includes(r));
    // The person's click ids, read again for what goes now.
    const facts = await factsFor(db, happened.map((r) => r.contact_id).filter((x): x is string => !!x), [account.platform], await conversionReach(db, released));
    for (let i = 0; i < happened.length; i += CONVERSION_BATCH) {
      const batch = happened.slice(i, i + CONVERSION_BATCH);
      const events: OutEvent[] = batch.map((r) => {
        const at = new Date(r.happened_at);
        const click = r.contact_id ? clickFor(account.platform, facts.clicks.get(r.contact_id) ?? [], at) : null;
        return {
          id: sentIdOf(r.event_id, accountId),
          name: dest.target.eventName,
          time: at,
          value: r.value_minor === null ? null : r.value_minor / 100,
          currency: r.value_minor === null ? null : r.currency,
          // As the platform's own lists take it (Google folds a Gmail address), so an event matches the person its lists do.
          emailSha256: r.email ? hashEmail(account.platform, r.email) : null,
          clickIds: click ? { [click.kind]: click.value } : {},
          country: regionOf(r.country),
          consent: r.named_yes ? "granted" : null,
          sourceUrl: r.page_url,
          actionSource: r.source === "signup" ? "web" : "crm",
        };
      });
      try {
        const answers = await platform.sendEvents(conn, account, dest.target, events, now);
        for (const [n, a] of answers.entries()) {
          await settle(db, batch[n]!.event_id, accountId, a, batch[n]!.attempts, now);
          if (a.state === "sent") out.sent += 1;
          else if (a.state === "failed") out.failed += 1;
          else if (a.state !== "pending") out.refused += 1;
        }
      } catch (err) {
        if (!isAdPlatformError(err)) throw err;
        // The key refused, or the account needs reconnecting at Zernio: not these events' fault. They stay due (the claim
        // is let go), the connection or account is marked, and nothing more goes until it is fixed.
        if (stopsSending(err.kind)) {
          await troubled(db, opened, accountId, account.platform, err.kind, err.detail, err.scope, now);
          return;
        }
        for (const r of batch) await settle(db, r.event_id, accountId, { id: r.event_id, state: err.kind === "transient" || err.kind === "rate_limited" ? "failed" : "refused", detail: err.detail }, r.attempts, now, err.retryAfterSeconds);
        out.failed += batch.length;
        await troubled(db, opened, accountId, account.platform, err.kind, err.detail, err.scope, now);
      }
    }
    for (const r of corrections) {
      const [first] = (await db.execute(sql`
        SELECT s.state FROM ad_conversion_events e JOIN ad_conversion_sends s ON s.event_id = e.id AND s.account_id = ${accountId}
        WHERE e.conversion_id = ${r.conversion_id} AND e.source_ref = ${r.source_ref} AND e.kind = 'happened' AND e.occurrence = ${r.occurrence}`)) as unknown as Array<{ state: string }>;
      const original = (await db.execute(sql`SELECT id FROM ad_conversion_events WHERE conversion_id = ${r.conversion_id} AND source_ref = ${r.source_ref} AND kind = 'happened' AND occurrence = ${r.occurrence}`)) as unknown as Array<{ id: string }>;
      const where = and(eq(adConversionSends.eventId, r.event_id), eq(adConversionSends.accountId, accountId));
      // The original has not gone yet (its wait, a retry, Zernio still trying): a taking back stops it from going at
      // all; a new value goes with it instead. Only once it settled is there anything to correct.
      if (original[0] && first && ["waiting", "due"].includes(first.state)) {
        const originalWhere = and(eq(adConversionSends.eventId, original[0].id), eq(adConversionSends.accountId, accountId));
        if (r.kind === "taken_back") await db.update(adConversionSends).set({ state: "not_sent", reason: "taken_back", sendAfter: null }).where(originalWhere);
        else await db.update(adConversionEvents).set({ valueMinor: r.value_minor, currency: r.currency }).where(eq(adConversionEvents.id, original[0].id));
        await db.update(adConversionSends).set({ state: "not_sent", reason: "nothing_sent", platformDetail: "Nothing had gone yet: the event goes as it is now, or not at all.", claimedUntil: null }).where(where);
        continue;
      }
      if (original[0] && first?.state === "checking") continue;
      if (first?.state !== "sent" || !original[0]) {
        await db.update(adConversionSends).set({ state: "not_sent", reason: "nothing_sent", platformDetail: "Nothing was sent to correct." }).where(where);
        continue;
      }
      // A new value re-asserts the conversion: only for a person who still allows it. A taking back always goes.
      if (r.kind === "value_changed" && !(r.contact_id && (await factsFor(db, [r.contact_id], [account.platform], await conversionReach(db, released))).allowed(r.contact_id, account.platform)?.allowed)) {
        await db.update(adConversionSends).set({ state: "not_sent", reason: "not_allowed_now", claimedUntil: null }).where(where);
        continue;
      }
      try {
        const said = await platform.correctEvent(conn, account, sentIdOf(original[0].id, accountId), r.kind === "taken_back" ? "retract" : { value: r.value_minor === null ? null : r.value_minor / 100, currency: r.currency }, now);
        await db.update(adConversionSends).set(said === "done" ? { state: "sent", sentAt: now, attempts: r.attempts + 1 } : { state: "not_sent", reason: "no_corrections" }).where(where);
      } catch (err) {
        if (!isAdPlatformError(err)) throw err;
        if (stopsSending(err.kind)) {
          await troubled(db, opened, accountId, account.platform, err.kind, err.detail, err.scope, now);
          return;
        }
        await settle(db, r.event_id, accountId, { id: r.event_id, state: err.kind === "transient" || err.kind === "rate_limited" ? "failed" : "refused", detail: err.detail }, r.attempts, now, err.retryAfterSeconds);
      }
    }
  }
}

/** A refusal about the key or the account rather than the events: sending stops, and what is due waits for the fix. */
const stopsSending = (kind: string) => kind === "auth_revoked" || kind === "forbidden";

/** The managers are told once per account and cause. A refused key breaks the connection. */
async function troubled(db: Db, opened: Extract<Awaited<ReturnType<typeof openAccount>>, { conn: unknown }>, accountId: string, platform: "google" | "meta" | "linkedin" | "microsoft", kind: string, detail: string, scope: "account" | "connection", now: Date): Promise<void> {
  if (kind !== "auth_revoked" && kind !== "forbidden" && kind !== "terms") return;
  if (scope === "account" && kind !== "terms") await db.update(adAccounts).set({ state: "broken", stateDetail: detail }).where(eq(adAccounts.id, accountId));
  else if (scope === "connection" && kind !== "terms") await breakConnection(db, opened.connection, kind, now);
  await tellManagers(db, { topic: "trouble", tone: "warning", title: `Conversions to ${LIMITS[platform].label} need a look`, body: detail, href: "/ads#accounts", groupKey: `ad-conversions:${accountId}:${kind}` });
}

export async function queueDueSends(db: Db, now: Date): Promise<number> {
  const sending = (await db.execute(sql`
    SELECT DISTINCT s.account_id FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id JOIN ad_conversions v ON v.id = e.conversion_id
      JOIN ad_accounts a ON a.id = s.account_id JOIN ad_connections cn ON cn.id = a.connection_id
    WHERE v.state = 'live' AND a.state NOT IN ('broken', 'removed') AND cn.state = 'connected'
      AND (s.state = 'due' OR (s.state IN ('waiting', 'checking') AND s.send_after <= ${now.toISOString()}::timestamptz))`)) as unknown as Array<{ account_id: string }>;
  const { enqueueJob } = await import("@/lib/jobs/service");
  for (const s of sending) await enqueueJob(db, "paid.conversions_send", { accountId: s.account_id }, { idempotencyKey: `paid-send:${s.account_id}:${now.toISOString().slice(0, 16)}` });
  return sending.length;
}

export async function sendAgain(db: Db, by: { id: string }, eventId: string, accountId: string, now: Date = new Date()): Promise<Refused | { queued: true }> {
  const [row] = (await db.execute(sql`
    SELECT s.state, v.state AS conversion_state FROM ad_conversion_sends s JOIN ad_conversion_events e ON e.id = s.event_id JOIN ad_conversions v ON v.id = e.conversion_id
    WHERE s.event_id = ${eventId} AND s.account_id = ${accountId}`)) as unknown as Array<{ state: string; conversion_state: string }>;
  if (!row || (row.state !== "failed" && row.state !== "refused") || row.conversion_state !== "live") return { error: CONVERSION_REFUSE.sendAgain };
  await db.update(adConversionSends).set({ state: "due", attempts: 0, sendAfter: null }).where(and(eq(adConversionSends.eventId, eventId), eq(adConversionSends.accountId, accountId)));
  const { enqueueJob } = await import("@/lib/jobs/service");
  await enqueueJob(db, "paid.conversions_send", { accountId }, { idempotencyKey: `paid-send:${accountId}:${now.toISOString().slice(0, 16)}` });
  await writeAudit(db, { actor: { type: "user", id: by.id }, action: "paid.conversion_sent_again", targetType: "ad_conversion_event", targetId: eventId, meta: { account_id: accountId } });
  return { queued: true };
}
