import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { loadChannels } from "@/lib/revenue/channels";
import { adCostsByMonth, addCost, costDays, listCosts, OBJECT_KINDS, removeCost, updateCost, type CostInput, type CostRow } from "@/lib/revenue/costs";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { COSTS_COPY, REVENUE_REFUSE } from "@/lib/revenue/words";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, type Tool } from "./kit";

/** A row from ads is read only here. */

const FIELDS = {
  from_day: { type: "string", description: "The first day it covers, YYYY-MM-DD (a month by hand: its first day)" },
  to_day: { type: "string", description: "The last day it covers, YYYY-MM-DD, at most a year after the first" },
  amount_minor: { type: "integer", minimum: 1, description: "The amount in hundredths of the currency, as Fennec keeps every currency: 2160 USD is 216000, 1000 JPY is 100000" },
  currency: { type: "string", description: "Three letters, such as USD" },
  channel_id: { type: "string", description: "A channel's id from list_channels" },
  campaign: { type: "string", description: "Optional: a campaign name's tag" },
  object_kind: { type: "string", enum: [...OBJECT_KINDS], description: "Optional: the kind of thing it paid for" },
  object_id: { type: "string", description: "Optional, with object_kind: the thing's id" },
  note: { type: "string", description: "Optional: at most 300 characters" },
} as const;

const shape = (c: CostRow) => ({
  cost_id: c.id,
  from_day: c.fromDay,
  to_day: c.toDay,
  amount: { minor: c.amountMinor, currency: c.currency },
  channel_id: c.channelId,
  campaign: c.campaignSlug,
  thing: c.objectKind ? { kind: c.objectKind, id: c.objectId } : null,
  note: c.note,
  source: c.source,
  count_with_ads: c.countWithAds,
});
const input = (args: Record<string, unknown>): CostInput => Object.fromEntries(Object.keys(FIELDS).filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));

const listCostsTool: Tool = {
  def: {
    name: "list_costs",
    title: "Marketing spend",
    description:
      "What marketing spent, newest first, as Results lists it: each cost entered by hand, with the days of it not counted " +
      "because ad spend read from a platform covers its channel then (not_counted, and why; count_with_ads true counts it as well), and from_ads: what the ad platforms " +
      "spent, by month, channel and currency, read only (Ads, Spend has each campaign and day). year limits it to what overlaps that year. Changes nothing.",
    inputSchema: { type: "object", properties: { year: { type: "integer", description: "Optional: only costs overlapping this year" } } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    if (!(await mayReadRevenue(db, ctx.user))) return refuse(REVENUE_REFUSE.read);
    const year = typeof args.year === "number" ? args.year : null;
    const [costs, months, set] = await Promise.all([listCosts(db, { year, source: "manual" }), adCostsByMonth(db, { year }), loadChannels(db)]);
    const days = await costDays(db, costs);
    const names = new Map(set.channels.map((c) => [c.id, c.name]));
    return answer({
      costs: costs.map((c) => {
        const spans = days.get(c.id)?.notCounted ?? [];
        return { ...shape(c), not_counted: spans.map((x) => ({ from_day: x.from, to_day: x.to })), not_counted_why: spans.length ? COSTS_COPY.notCounted(spans) : null };
      }),
      from_ads: months.map((m) => ({ month: m.month, channel_id: m.channelId, channel: names.get(m.channelId) ?? null, amount: { minor: m.minor, currency: m.currency }, days: m.days })),
    });
  },
};

const addCostTool: Tool = {
  def: {
    name: "add_cost",
    title: "Add a cost",
    description: `Enter what was spent, for a person who can manage ${HEAD.name}: an amount in a currency for a span of days, for a channel, optionally a campaign or a thing, with a note. Results pro-rates it by days into each period. Returns the cost.`,
    inputSchema: { type: "object", properties: { ...FIELDS }, required: ["from_day", "to_day", "amount_minor", "currency", "channel_id"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addCost(getDb(), ctx.user, input(args));
    if (isRefused(done)) return refuse(done.error);
    return answer(shape(done));
  },
};

const updateCostTool: Tool = {
  def: {
    name: "update_cost",
    title: "Change a cost",
    description: `Change a cost entered by hand, for a person who can manage ${HEAD.name}: only the fields sent change, count_with_ads among them. A cost from ads is refused: change it there. Returns the cost.`,
    inputSchema: {
      type: "object",
      properties: {
        cost_id: { type: "string", description: "From list_costs" },
        ...FIELDS,
        count_with_ads: { type: "boolean", description: "Optional: true counts it as well as ad spend read on its channel and days (a different spend); false, the default, leaves it out on those days" },
      },
      required: ["cost_id"],
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateCost(getDb(), ctx.user, strArg(args.cost_id), { ...input(args), ...(args.count_with_ads !== undefined ? { count_with_ads: args.count_with_ads } : {}) });
    if (isRefused(done)) return refuse(done.error);
    return answer(shape(done));
  },
};

const removeCostTool: Tool = {
  def: {
    name: "remove_cost",
    title: "Remove a cost",
    description: `Remove a cost entered by hand, for a person who can manage ${HEAD.name}: Results stops counting it in every period it covered. confirm repeats cost_id. A cost from ads is refused: change it there.`,
    inputSchema: { type: "object", properties: { cost_id: { type: "string", description: "From list_costs" }, ...confirmProp("cost_id") }, required: ["cost_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "cost_id" },
  },
  handler: async (ctx, args) => {
    const done = await removeCost(getDb(), ctx.user, strArg(args.cost_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(done);
  },
};

export const revenueCostTools: readonly Tool[] = [listCostsTool, addCostTool, updateCostTool, removeCostTool];
