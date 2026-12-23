import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { AdAccountPlatform } from "@/lib/db/schema";
import { classify, loadChannels, type ChannelSet, type Classed } from "@/lib/revenue/channels";
import { cleanTag } from "@/lib/revenue/collect";
import { adCostsLock, recordAdCosts } from "@/lib/revenue/costs";
import { TAG_PARAMETERS } from "./clicks";
import { LIMITS, PLATFORM_ORDER } from "./platforms/limits";
import { SPEND_IN_RESULTS } from "./words";

/**
 * Synced spend is written into the revenue area's costs, one row a day per account, channel, Growth campaign and
 * currency, so every figure sums one table. The same accounts count as on Ads, Spend.
 */

const CLICK_OF: Readonly<Record<AdAccountPlatform, string>> = { google: "gclid", meta: "fbclid", linkedin: "li_fat_id", microsoft: "msclkid" };

export function landingOf(platform: AdAccountPlatform): Classed {
  const tags = new URLSearchParams(TAG_PARAMETERS.find((t) => t.platform === platform)?.value ?? "");
  return { source: tags.get("utm_source") ?? "", medium: tags.get("utm_medium") ?? "", campaign: "", referrer: "", click: CLICK_OF[platform] };
}

export interface AdChannel {
  platform: AdAccountPlatform;
  channelId: string;
  channel: string;
  /** False: the company's rules place none of its ad traffic, so it counts where unplaced traffic does (Other). */
  placed: boolean;
  words: string;
}

export function adChannels(set: ChannelSet): AdChannel[] {
  return PLATFORM_ORDER.map((platform) => {
    const ch = classify(set, landingOf(platform));
    const placed = ch.fixed !== "other";
    return { platform, channelId: ch.id, channel: ch.name, placed, words: (placed ? SPEND_IN_RESULTS.placed : SPEND_IN_RESULTS.unplaced)(LIMITS[platform].label, ch.name) };
  });
}

const LIVE = sql`a.state <> 'removed' AND 'spend' = ANY(a.uses) AND cn.state <> 'disconnected'`;

/**
 * A day spent nothing (to the cent) is no cost. A campaign carries the Growth campaign name its first joining tag
 * names, cleaned as a visit's utm_campaign is. Safe to run any number of times, and on a database with no spend.
 */
export async function costsFromSpend(db: DbOrTx, opts: { accountId?: string } = {}): Promise<{ written: number; retired: number }> {
  return db.transaction(async (dbx) => {
    // One writer of ads' costs at a time, and the lock before anything is read: the channels, the accounts that count,
    // the campaign names and the spend are all as they are once the writer before this one has committed.
    await adCostsLock(dbx);
    const channels = adChannels(await loadChannels(dbx));
    const live = (await dbx.execute<{ id: string }>(sql`SELECT a.id FROM ad_accounts a JOIN ad_connections cn ON cn.id = a.connection_id WHERE ${LIVE}`)).map((r) => `paid:${r.id}:`);
    const names = new Set((await dbx.execute<{ slug: string }>(sql`SELECT slug FROM campaign_names`)).map((r) => r.slug));
    const one = opts.accountId ? sql`AND account_id = ${opts.accountId}` : sql``;
    const joined = names.size ? await dbx.execute<{ account_id: string; remote_id: string; tags: string[] }>(sql`SELECT account_id, remote_id, tags FROM ad_campaigns WHERE cardinality(tags) > 0 ${one}`) : [];
    const slugs = joined.flatMap((c) => {
      const slug = c.tags.map((t) => cleanTag(t)).find((t) => t && names.has(t));
      return slug ? [{ a: c.account_id, r: c.remote_id, s: slug }] : [];
    });
    const channelOf = sql`(CASE a.platform ${sql.join(channels.map((c) => sql`WHEN ${c.platform} THEN ${c.channelId}`), sql` `)} END)::text`;
    // One cost a day per account, channel, Growth campaign and currency: its campaigns' millionths added first and rounded
    // once, half up as Ads, Spend rounds (`amountOf`), so Results is Ads, Spend's figure for the day to the cent.
    const minor = sql`floor((sum(s.cost_micros) + 5000) / 10000)`;
    const want = sql`
      SELECT 'paid:' || s.account_id || ':' || ${channelOf} || ':' || coalesce(j.s, '') || ':' || upper(s.currency) || ':' || s.day::text AS external_ref,
             s.day, ${minor}::bigint AS amount_minor, upper(s.currency) AS currency, ${channelOf} AS channel_id, j.s AS campaign_slug
      FROM ad_spend_days s JOIN ad_accounts a ON a.id = s.account_id JOIN ad_connections cn ON cn.id = a.connection_id
      LEFT JOIN jsonb_to_recordset(${JSON.stringify(slugs)}::jsonb) AS j(a text, r text, s text) ON j.a = s.account_id AND j.r = s.campaign_remote_id
      WHERE ${LIVE} AND upper(s.currency) ~ '^[A-Z]{3}$' ${opts.accountId ? sql`AND s.account_id = ${opts.accountId}` : sql``}
      GROUP BY s.account_id, a.platform, j.s, upper(s.currency), s.day
      HAVING ${minor} > 0`;
    return recordAdCosts(dbx, want, { prefix: opts.accountId ? `paid:${opts.accountId}:` : "paid:", live });
  });
}
