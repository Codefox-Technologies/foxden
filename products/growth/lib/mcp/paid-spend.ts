import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { getDb } from "@/lib/db/client";
import { amountOf, spendBetween, type SpendLine } from "@/lib/paid/spend";
import { adChannels } from "@/lib/paid/spend-costs";
import { SPEND_REFUSE } from "@/lib/paid/words";
import { loadChannels } from "@/lib/revenue/channels";
import { isDay } from "@/lib/time/zones";
import { answer, READ, refuse, type Tool } from "./kit";

/** In each account's own currency, never converted, never added across accounts. */

const BY = ["account", "campaign", "day", "tag"] as const;
/** To the nearest cent, by digits. */
const amount = (micros: bigint, currency: string) => `${amountOf(micros)} ${currency}`;

const lineOut = (l: SpendLine) => ({
  account_id: l.accountId,
  account: l.accountName,
  platform: l.platform,
  currency: l.currency,
  ...(l.campaign ? { campaign: { remote_id: l.campaign.remoteId, name: l.campaign.name, tags: l.campaign.tags } } : {}),
  ...(l.day ? { day: l.day } : {}),
  ...(l.tag !== undefined ? { tag: l.tag || null } : {}),
  spend: amount(l.costMicros, l.currency),
  cost_micros: l.costMicros.toString(),
  clicks: l.clicks,
  impressions: l.impressions,
  read_at: iso(l.readAt),
  may_still_change: !l.settled,
});

const getAdSpend: Tool = {
  def: {
    name: "get_ad_spend",
    title: "Get what the ads cost: each ad account's spend",
    description:
      "What the ads cost: what each ad account (Google Ads, Meta, LinkedIn, Microsoft Advertising) spent between two days, " +
      "this month or last (each account's own days), grouped by account, campaign, day or tag " +
      "(the utm_campaign values a campaign joins). Each line is one account's, in its own currency and the platform's own " +
      "figures: never converted, never added across accounts. A figure inside the platform's re-read window may still " +
      "change and says so. in_results says the Results channel each platform's spend counts under. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "The first day, YYYY-MM-DD" },
        to: { type: "string", description: "The last day, YYYY-MM-DD" },
        by: { type: "string", enum: [...BY], description: "account (the default), campaign, day or tag" },
        account_ids: { type: "array", items: { type: "string" }, description: "Optional: only these ad accounts, from list_ad_accounts" },
      },
      required: ["from", "to"],
    },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const from = strArg(args.from);
    const to = strArg(args.to);
    if (!isDay(from) || !isDay(to) || from > to || new Date(to).getTime() - new Date(from).getTime() > 731 * 86_400_000) return refuse(SPEND_REFUSE.range);
    const by = args.by === undefined ? "account" : args.by;
    if (!BY.includes(by as (typeof BY)[number])) return refuse(SPEND_REFUSE.by);
    const ids = Array.isArray(args.account_ids) ? args.account_ids.filter((x): x is string => typeof x === "string") : undefined;
    const lines = await spendBetween(getDb(), { from, to, by: by as (typeof BY)[number], accountIds: ids });
    const platforms = new Set(lines.map((l) => l.platform));
    const inResults = adChannels(await loadChannels(getDb())).filter((c) => platforms.has(c.platform));
    return answer({ from, to, by, lines: lines.map(lineOut), in_results: inResults.map((c) => ({ platform: c.platform, channel_id: c.channelId, channel: c.channel, placed: c.placed, words: c.words })) });
  },
};

export const paidSpendTools: readonly Tool[] = [getAdSpend];
