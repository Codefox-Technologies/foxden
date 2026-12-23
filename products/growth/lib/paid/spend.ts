import { and, eq, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { Db, DbOrTx } from "@/lib/db/client";
import { adAccounts, adCampaigns, adSpendDays, type AdAccountPlatform } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { wallTimeToUtc, zoneDate } from "@/lib/time/zones";
import { openAccount } from "./accounts";
import { adapterFor } from "./platforms";
import { LIMITS, SPEND } from "./platforms/limits";
import { isAdPlatformError } from "./platforms/types";
import { costsFromSpend } from "./spend-costs";
import { SPEND_REFUSE } from "./words";

/**
 * Kept in the account's own currency (exact millionths), never added across accounts or currencies. `spendBetween` is
 * the only way another area reads spend.
 */

const DAY_MS = 86_400_000;
/** The days Zernio imported when the account was connected. */
export const FIRST_READ_DAYS = 90;
/** How long before a history still importing is read again. */
const PENDING_RETRY_MS = 15 * 60_000;
/** The next slice of a read runs this much later: inside a service's per-minute limit, never a wait inside a job. */
const SLICE_GAP_MS = 60_000;

const dayOf = (d: Date, zone: string | null): string => {
  const z = zoneDate(d, zone ?? "UTC");
  return `${z.year}-${String(z.month).padStart(2, "0")}-${String(z.day).padStart(2, "0")}`;
};
const minus = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() - n * DAY_MS).toISOString().slice(0, 10);

export function guessTags(remoteId: string, name: string): string[] {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return [...new Set([remoteId, slug].filter(Boolean))];
}

/**
 * A read with campaigns left, or refused for now, keeps what it read and queues the rest (the same range, after the
 * last campaign read, whether any slice found days still importing): no run ever waits inside itself.
 */
export interface SpendReadOpts {
  from?: string;
  to?: string;
  after?: string | null;
  pending?: boolean;
}

export async function readAccountSpend(db: Db, accountId: string, now: Date = new Date(), opts: SpendReadOpts = {}): Promise<{ days: number; pending: boolean } | Refused> {
  const opened = await openAccount(db, accountId);
  if ("error" in opened) return opened;
  const { row, conn, account } = opened;
  if (!row.uses.includes("spend")) return { error: SPEND_REFUSE.notUsed };
  if (opened.connection.state !== "connected") return { error: SPEND_REFUSE.reconnect };
  const to = opts.to ?? dayOf(now, row.timeZone);
  const from = opts.from ?? (row.spendPendingFrom ? row.spendPendingFrom : row.spendReadAt ? minus(to, SPEND[account.platform].rereadDays) : minus(to, FIRST_READ_DAYS - 1));
  let read: Awaited<ReturnType<NonNullable<ReturnType<typeof adapterFor>>["readSpend"]>>;
  try {
    // The account's own currency rides along: a campaign Zernio lists without one is in its account's.
    read = await adapterFor(conn.platform)!.readSpend(conn, { ...account, config: { currency: row.currency, ...account.config } }, from, to, now, { after: opts.after ?? null });
  } catch (err) {
    if (!isAdPlatformError(err)) throw err;
    if (err.kind === "auth_revoked" || err.kind === "forbidden") {
      await tellManagers(db, { topic: "trouble", tone: "warning", title: `Spend from ${row.name} could not be read`, body: err.detail, href: "/ads#accounts", groupKey: `ad-spend:${accountId}:${err.kind}` });
    }
    // Refused for now (slow down, a passing failure): read again the same day, never left to the next morning.
    if (err.kind === "rate_limited" || err.kind === "transient") await readLater(db, accountId, now, err.retryAfterSeconds, { from, to, after: opts.after ?? null, pending: !!opts.pending }, err.kind === "rate_limited" ? SLICE_GAP_MS : PENDING_RETRY_MS);
    return { error: `${LIMITS[account.platform].label} did not answer: ${err.detail}` };
  }
  const pendingSoFar = !!opts.pending || read.pendingFrom !== null;
  await db.transaction(async (tx) => {
    const byCampaign = new Map<string, { name: string; status: string | null; first: string; last: string }>();
    for (const r of read.rows) {
      const have = byCampaign.get(r.campaignRemoteId);
      byCampaign.set(r.campaignRemoteId, { name: r.campaignName, status: r.status, first: have && have.first < r.day ? have.first : r.day, last: have && have.last > r.day ? have.last : r.day });
    }
    for (const [remoteId, c] of byCampaign) {
      await tx
        .insert(adCampaigns)
        .values({ id: newId("acm"), accountId, remoteId, name: c.name, status: c.status, tags: guessTags(remoteId, c.name), firstSeen: c.first, lastSeen: c.last })
        .onConflictDoUpdate({
          target: [adCampaigns.accountId, adCampaigns.remoteId],
          set: {
            name: c.name,
            status: c.status,
            firstSeen: sql`least(${adCampaigns.firstSeen}, ${c.first}::date)`,
            lastSeen: sql`greatest(${adCampaigns.lastSeen}, ${c.last}::date)`,
            // A person's tags stay; Growth's own guess follows the name.
            tags: sql`CASE WHEN ${adCampaigns.tagsSetBy} IS NULL THEN excluded.tags ELSE ${adCampaigns.tags} END`,
          },
        });
    }
    for (const r of read.rows)
      await tx
        .insert(adSpendDays)
        .values({ accountId, campaignRemoteId: r.campaignRemoteId, day: r.day, currency: r.currency, costMicros: r.costMicros, impressions: r.impressions, clicks: r.clicks, readAt: now })
        .onConflictDoUpdate({ target: [adSpendDays.accountId, adSpendDays.campaignRemoteId, adSpendDays.day], set: { currency: r.currency, costMicros: r.costMicros, impressions: r.impressions, clicks: r.clicks, readAt: now } });
    // A slice with campaigns left is not yet the account's read: only the last slice marks it read, and says whether
    // any slice found days still importing.
    if (!read.incomplete) await tx.update(adAccounts).set({ spendReadAt: now, spendPendingFrom: pendingSoFar ? from : null }).where(eq(adAccounts.id, accountId));
    await costsFromSpend(tx, { accountId });
  });
  if (read.incomplete) await readLater(db, accountId, now, read.retryAfterSeconds ?? null, { from, to, after: read.next ?? opts.after ?? null, pending: pendingSoFar }, SLICE_GAP_MS);
  else if (pendingSoFar) await enqueueJob(db, "paid.spend_read", { accountId }, { runAt: new Date(now.getTime() + PENDING_RETRY_MS), idempotencyKey: `paid-spend:${accountId}:pending:${now.toISOString().slice(0, 15)}` });
  return { days: new Set(read.rows.map((r) => r.day)).size, pending: pendingSoFar };
}

/** At least `PENDING_RETRY_MS` after a refusal, and never before the service's Retry-After. */
async function readLater(db: Db, accountId: string, now: Date, retryAfterSeconds: number | null, rest: Required<SpendReadOpts>, gapMs: number = PENDING_RETRY_MS): Promise<void> {
  const runAt = new Date(now.getTime() + Math.max(gapMs, (retryAfterSeconds ?? 0) * 1000));
  await enqueueJob(db, "paid.spend_read", { accountId, ...rest }, { runAt, idempotencyKey: `paid-spend:${accountId}:rest:${rest.from}:${rest.to}:${rest.after ?? "start"}:${now.toISOString().slice(0, 16)}` });
}

export async function dueSpendReads(db: Db, now: Date): Promise<number> {
  const rows = await db.select().from(adAccounts).where(and(sql`${adAccounts.state} <> 'removed'`, sql`'spend' = ANY(${adAccounts.uses})`));
  let n = 0;
  for (const a of rows) {
    const today = dayOf(now, a.timeZone);
    const morning = wallTimeToUtc(today, "06:00", a.timeZone ?? "UTC").at;
    // An account never read is read at once (its history); after that, once each morning from 06:00 in its zone.
    if (a.spendReadAt && (now.getTime() < morning.getTime() || a.spendReadAt.getTime() >= morning.getTime())) continue;
    await enqueueJob(db, "paid.spend_read", { accountId: a.id }, { idempotencyKey: `paid-spend:${a.id}:${today}` });
    n += 1;
  }
  return n;
}

export function amountOf(micros: bigint): string {
  const cents = (micros + 5_000n) / 10_000n;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export interface SpendLine {
  platform: AdAccountPlatform;
  accountId: string;
  accountName: string;
  currency: string;
  campaign?: { remoteId: string; name: string; tags: string[] };
  day?: string;
  tag?: string;
  costMicros: bigint;
  clicks: number | null;
  impressions: number | null;
  readAt: Date;
  /** False inside the platform's re-read window: the figure may still change. */
  settled: boolean;
}

/** Never sums across accounts or currencies. */
export async function spendBetween(dbx: DbOrTx, q: { from: string; to: string; by: "account" | "campaign" | "day" | "tag"; accountIds?: readonly string[] }, now: Date = new Date()): Promise<SpendLine[]> {
  const only = q.accountIds?.length ? sql`AND s.account_id IN ${[...q.accountIds]}` : sql``;
  // Only accounts in use for spend: a removed one's days stay in the table, never in a figure. A platform account has one
  // row that is not removed (ad_accounts_live_key), so one connected again (a new row, its days read again) counts once.
  const rows = (await dbx.execute(sql`
    SELECT s.account_id, a.platform, a.name AS account_name, a.time_zone, s.currency, s.campaign_remote_id, s.day::text AS day,
      s.cost_micros::text AS cost_micros, s.clicks, s.impressions, s.read_at, c.name AS campaign_name, c.tags
    FROM ad_spend_days s JOIN ad_accounts a ON a.id = s.account_id JOIN ad_connections cn ON cn.id = a.connection_id
    LEFT JOIN ad_campaigns c ON c.account_id = s.account_id AND c.remote_id = s.campaign_remote_id
    WHERE s.day >= ${q.from}::date AND s.day <= ${q.to}::date ${only}
      AND a.state <> 'removed' AND 'spend' = ANY(a.uses) AND cn.state <> 'disconnected'
    ORDER BY a.name, s.day`)) as unknown as Array<{ account_id: string; platform: AdAccountPlatform; account_name: string; time_zone: string | null; currency: string; campaign_remote_id: string; day: string; cost_micros: string; clicks: number | null; impressions: number | null; read_at: string | Date; campaign_name: string | null; tags: string[] | null }>;
  const groups = new Map<string, SpendLine>();
  for (const r of rows) {
    const settledFrom = minus(dayOf(now, r.time_zone), SPEND[r.platform].rereadDays);
    const tags = q.by === "tag" ? (r.tags?.length ? r.tags : [""]) : [null];
    for (const tag of tags) {
      const key = [r.account_id, r.currency, q.by === "campaign" ? r.campaign_remote_id : "", q.by === "day" ? r.day : "", tag ?? ""].join("|");
      const have = groups.get(key);
      const add = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
      const line: SpendLine = have ?? {
        platform: r.platform,
        accountId: r.account_id,
        accountName: r.account_name,
        currency: r.currency,
        ...(q.by === "campaign" ? { campaign: { remoteId: r.campaign_remote_id, name: r.campaign_name ?? r.campaign_remote_id, tags: r.tags ?? [] } } : {}),
        ...(q.by === "day" ? { day: r.day } : {}),
        ...(q.by === "tag" ? { tag: tag ?? "" } : {}),
        costMicros: 0n,
        clicks: null,
        impressions: null,
        readAt: new Date(r.read_at),
        settled: true,
      };
      line.costMicros += BigInt(r.cost_micros);
      line.clicks = add(line.clicks, r.clicks === null ? null : Number(r.clicks));
      line.impressions = add(line.impressions, r.impressions === null ? null : Number(r.impressions));
      if (new Date(r.read_at) < line.readAt) line.readAt = new Date(r.read_at);
      if (r.day >= settledFrom) line.settled = false;
      groups.set(key, line);
    }
  }
  return [...groups.values()];
}

/** LinkedIn's spend past a year, deleted (its terms keep an ad account's reporting data one year). */
export async function sweepSpend(db: Db, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    let gone = 0;
    for (const [platform, s] of Object.entries(SPEND) as Array<[AdAccountPlatform, (typeof SPEND)[AdAccountPlatform]]>) {
      if (!s.keepDays) continue;
      const before = new Date(now.getTime() - s.keepDays * DAY_MS).toISOString().slice(0, 10);
      const rows = (await tx.execute(sql`
        DELETE FROM ad_spend_days d USING ad_accounts a WHERE a.id = d.account_id AND a.platform = ${platform} AND d.day < ${before}::date RETURNING d.day`)) as unknown as unknown[];
      gone += rows.length;
    }
    // A swept day leaves Results with it, in the same transaction: the only way a day read stops counting.
    if (gone) await costsFromSpend(tx);
    return gone;
  });
}
