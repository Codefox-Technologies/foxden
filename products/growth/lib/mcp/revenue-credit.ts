import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { ANALYTICS_FLAG_KEYS, analyticsAskWords, getAnalyticsSettings, setAnalyticsSettings } from "@/lib/analytics/settings";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { CHANNEL_FIELDS, CHANNEL_OPS, channelsFingerprint, loadChannels, previewChannels, setChannels, type ChannelsInput } from "@/lib/revenue/channels";
import { MODELS, type Model } from "@/lib/revenue/credit";
import { CREDIT_BY, listWonDeals, mayReadRevenue, PERIODS, revenueCredit, revenueOverview, setResultsRules, type CreditBy, type Money, type Period, type RevenueScope, type Span } from "@/lib/revenue/revenue";
import { touchLabel } from "@/lib/revenue/touch-words";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { COSTS_COPY, MODEL_WORDS, REVENUE_HONESTY, REVENUE_REFUSE } from "@/lib/revenue/words";
import { answer, CHANGE, READ, refuse, type Tool } from "./kit";

/**
 * Money is `{ minor, currency }`, never summed across currencies. Revenue is a manager's unless a manager opened it
 * to everyone.
 */

const PERIOD = { type: "string", enum: [...PERIODS], description: "this_month, this_quarter (the default), last_quarter, this_year or last_12_months, in Fennec's time zone" } as const;
const MONTH = { type: "string", description: "Optional: a calendar month instead of period, as YYYY-MM, in Fennec's time zone" } as const;
const MODEL = { type: "string", enum: [...MODELS], description: "first, last or linear; the company's default model when left out" } as const;

const readPeriod = (v: unknown): Period => (PERIODS.includes(v as Period) ? (v as Period) : "this_quarter");
const readModel = (v: unknown): Model | null => (MODELS.includes(v as Model) ? (v as Model) : null);
const scopeOf = (args: Record<string, unknown>): RevenueScope => ({ period: readPeriod(args.period), month: typeof args.month === "string" ? args.month : null, model: readModel(args.model) });
const span = (s: Span) => ({ name: s.name, from: s.from.toISOString(), to: s.to.toISOString(), time_zone: s.timeZone });
const money = (m: Money) => ({ minor: m.minor, currency: m.currency });
const honest = (model: Model) => ({ model, model_words: MODEL_WORDS[model], honesty: REVENUE_HONESTY });

const getRevenueTool: Tool = {
  def: {
    name: "get_revenue",
    title: "What marketing brought",
    description:
      "Marketing attribution for a period, as Results shows it: the money from deals closed per currency and " +
      "the share marketing touched, how many it brought (first touch before the deal was opened), helped (every touch after) or had no " +
      "touch, new customers, the average days from first touch to won, and the whole path (visits, sign-ups, deals opened, " +
      "won), what was spent (pro-rated by days, per currency; spent_from_ads: the part read from ad platforms) and the cost of a new customer within each currency. " +
      "credit breaks it down by channel (the default), source, campaign or piece of content (a post, page, email campaign, journey, form or short link): " +
      "each row's credited money, deals, new customers (fractions under linear) and touches and, except by source, what was spent on it, the cost of a new " +
      "customer and what came back per 1 spent. Credit is a model, not a fact: every answer says so. Changes nothing.",
    inputSchema: { type: "object", properties: { period: PERIOD, month: MONTH, model: MODEL, by: { type: "string", enum: [...CREDIT_BY], description: "What credit is broken down by: channel (the default), source, campaign or content" } } },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    if (!(await mayReadRevenue(getDb(), ctx.user))) return refuse(REVENUE_REFUSE.read);
    const by: CreditBy = CREDIT_BY.includes(args.by as CreditBy) ? (args.by as CreditBy) : "channel";
    const [r, credit] = await Promise.all([revenueOverview(getDb(), scopeOf(args)), revenueCredit(getDb(), { ...scopeOf(args), by })]);
    return answer({
      period: span(r.period),
      ...honest(r.model),
      won: r.won.map((w) => ({ ...money(w), deals: w.deals })),
      won_deals: r.wonDeals,
      touched_by_marketing: r.touched.map((w) => ({ ...money(w), deals: w.deals })),
      touched_deals: r.touchedDeals,
      brought: r.kinds.brought,
      helped: r.kinds.helped,
      no_touch: r.kinds.none,
      deals_without_value: r.noValue,
      new_customers: r.newCustomers,
      spent: r.spent.length ? r.spent.map(money) : COSTS_COPY.noSpend,
      spent_from_ads: r.spentFromAds.map(money),
      cost_per_new_customer: r.costPerNewCustomer.map((c) => ({ ...money(c), new_customers: c.newCustomers })),
      days_first_touch_to_won: r.daysToWon,
      path: { visits: r.path.visits, visits_counted_by: "UTC day", signups: r.path.signups, deals_opened: r.path.dealsOpened, won: r.path.won },
      credit_by: by,
      credit: credit.rows.map((x) => ({
        key: x.key,
        name: x.name,
        thing: x.thing,
        credited: x.credited.map(money),
        deals: x.deals,
        new_customers: x.newCustomers,
        touches: x.touches,
        ...(by === "source" ? {} : { spent: x.spent.length ? x.spent.map(money) : COSTS_COPY.noSpend, cost_per_new_customer: x.costPerNewCustomer.map(money), back_per_1_spent: x.backPerSpent }),
      })),
    });
  },
};

const listWonDealsTool: Tool = {
  def: {
    name: "list_won_deals",
    title: "Closed business and the marketing that led to it",
    description:
      "Closed business in a period, newest first, as Results lists it for attribution: each sale with its value, whether marketing brought " +
      "it, helped it or had no touch (then Fennec's lead source as a hint, never as credit), its first and last marketing touch, " +
      "how many there were, and path: each one in order, with its day. Read only. offset pages on. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: {
        period: PERIOD,
        month: MONTH,
        model: MODEL,
        kind: { type: "string", enum: ["brought", "helped", "none"], description: "Optional: only these" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "At most this many, 50 by default" },
        offset: { type: "integer", minimum: 0, description: "Skip this many (the last page's count)" },
      },
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    if (!(await mayReadRevenue(getDb(), ctx.user))) return refuse(REVENUE_REFUSE.read);
    const kind = args.kind === "brought" || args.kind === "helped" || args.kind === "none" ? args.kind : null;
    const r = await listWonDeals(getDb(), { ...scopeOf(args), kind, limit: typeof args.limit === "number" ? args.limit : 50, offset: typeof args.offset === "number" ? args.offset : 0 });
    return answer({
      period: span(r.period),
      ...honest(r.model),
      deals: r.deals.map((d) => ({ deal_id: d.id, title: d.title, company: d.companyName, won_at: d.wonAt.toISOString(), value: d.value ? money(d.value) : null, kind: d.kind, touches: d.touches, path: d.path.map((t) => ({ at: t.at.toISOString(), words: touchLabel(t) })), first_touch: d.first, last_touch: d.last, fennec_lead_source: d.leadSource, url: d.url })),
      more: r.more,
    });
  },
};

const CONDITION = {
  type: "object",
  properties: {
    field: { type: "string", enum: [...CHANNEL_FIELDS], description: "What the condition reads" },
    op: { type: "string", enum: [...CHANNEL_OPS], description: "How it compares; any: the field has a value" },
    values: { type: "array", items: { type: "string" }, description: "Lower case; none for any" },
  },
  required: ["field", "op"],
} as const;
const CHANNELS_SCHEMA = {
  channels: { type: "array", items: { type: "object", properties: { id: { type: "string", description: "An existing channel's id" }, name: { type: "string", description: "Its name, at most 40 characters" } }, required: ["name"] }, description: "Every channel, in order: an existing one by id, a new one by name. Email, Direct and Other stay." },
  rules: { type: "array", items: { type: "object", properties: { channel: { type: "string", description: "A channel's id or name" }, conditions: { type: "array", items: CONDITION } }, required: ["channel", "conditions"] }, description: "In order, first match wins; every condition of a rule must hold" },
} as const;

const readChannels = (args: Record<string, unknown>): ChannelsInput => ({ channels: (args.channels ?? []) as ChannelsInput["channels"], rules: (args.rules ?? []) as ChannelsInput["rules"] });

const listChannelsTool: Tool = {
  def: {
    name: "list_channels",
    title: "List channels",
    description:
      "The channels a touch is put in and their rules, in order (first match wins), with the fixed ones: an email click " +
      "is Email, a referral sign-up Referral, nothing at all Direct, anything else Other. fingerprint goes back with " +
      "set_channels. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async () => {
    const set = await loadChannels(getDb());
    return answer({
      channels: set.channels.map((c) => ({ id: c.id, name: c.name, fixed: c.fixed })),
      rules: set.rules.map((r) => ({ channel: r.channelId, channel_name: set.channels.find((c) => c.id === r.channelId)?.name ?? null, conditions: r.conditions })),
      fingerprint: channelsFingerprint(set),
    });
  },
};

const previewChannelsTool: Tool = {
  def: {
    name: "preview_channels",
    title: "Preview channels",
    description: "How the last 90 days' touches would be classed under channels and rules not yet saved: each channel now and then, and what moves. Saves nothing.",
    inputSchema: { type: "object", properties: { ...CHANNELS_SCHEMA }, required: ["channels", "rules"] },
    annotations: READ,
  },
  handler: async (_ctx, args) => {
    const r = await previewChannels(getDb(), readChannels(args));
    if (isRefused(r)) return refuse(r.error);
    return answer(r);
  },
};

const setChannelsTool: Tool = {
  def: {
    name: "set_channels",
    title: "Set channels",
    description:
      `Replace the channels and their rules, for a person who can manage ${HEAD.name}, with the fingerprint list_channels ` +
      "gave (so two people cannot overwrite each other). Nothing is rewritten: every figure is worked out again from the " +
      "new rules. A channel left out is archived. Returns the new fingerprint.",
    inputSchema: { type: "object", properties: { ...CHANNELS_SCHEMA, fingerprint: { type: "string", description: "From list_channels" } }, required: ["channels", "rules", "fingerprint"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const r = await setChannels(getDb(), ctx.user, { ...readChannels(args), fingerprint: strArg(args.fingerprint) });
    if (isRefused(r)) return refuse(r.error);
    return answer(r);
  },
};

const setResultsRulesTool: Tool = {
  def: {
    name: "set_results_rules",
    title: "Set results rules",
    description:
      `How revenue is worked out, for a person who can manage ${HEAD.name}: lookback_days (30 to 730: how long before a ` +
      "deal was opened its people's touches count; every won deal is credited again), default_model (first, last or " +
      "linear: the one shown first) and revenue_seen_by (managers, or everyone who can use it); and whether " +
      `${HEAD.name}'s own pages and the blog count views only (pages_views_only, blog_views_only) or look up no countries ` +
      "(pages_no_countries, blog_no_countries): off again waits for a person " +
      "while the hold is on. Returns the rules now, with what waits.",
    inputSchema: {
      type: "object",
      properties: {
        lookback_days: { type: "integer", minimum: 30, maximum: 730, description: "Optional: days before a deal was opened that its people's touches count (365 by default)" },
        default_model: { type: "string", enum: [...MODELS], description: "Optional: the model shown first" },
        revenue_seen_by: { type: "string", enum: ["managers", "everyone"], description: "Optional: who sees revenue, deal names and the people on deals" },
        pages_views_only: { type: "boolean", description: `Optional: ${HEAD.name}'s pages count views only, without telling visitors apart (off by default)` },
        blog_views_only: { type: "boolean", description: "Optional: the blog counts views only, without telling visitors apart (off by default)" },
        pages_no_countries: { type: "boolean", description: `Optional: never look up the country a visitor's address belongs to on ${HEAD.name}'s pages (off by default)` },
        blog_no_countries: { type: "boolean", description: "Optional: never look up the country a visitor's address belongs to on the blog (off by default)" },
        note: { type: "string", maxLength: 500, description: "For the person who releases a raise: why" },
      },
    },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const rules = {
      ...(args.lookback_days !== undefined ? { lookback_days: args.lookback_days as number } : {}),
      ...(args.default_model !== undefined ? { default_model: args.default_model as Model } : {}),
      ...(args.revenue_seen_by !== undefined ? { revenue_seen_by: args.revenue_seen_by as "managers" | "everyone" } : {}),
    };
    const counting = Object.fromEntries(ANALYTICS_FLAG_KEYS.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
    if (Object.keys(rules).length || !Object.keys(counting).length) {
      const r = await setResultsRules(db, ctx.user, rules);
      if (isRefused(r)) return refuse(r.error);
    }
    if (Object.keys(counting).length) {
      const c = await setAnalyticsSettings(db, ctx.user, { ...counting, note: args.note }, "tool");
      if (isRefused(c)) return refuse(c.error);
    }
    const s = await getRevenueSettings(db);
    const a = await getAnalyticsSettings(db);
    return answer({
      lookback_days: s.lookbackDays,
      default_model: s.defaultModel,
      revenue_seen_by: s.revenueSeenBy,
      pages_views_only: a.pagesViewsOnly,
      blog_views_only: a.blogViewsOnly,
      pages_no_countries: a.pagesNoCountries,
      blog_no_countries: a.blogNoCountries,
      waiting: a.askedAt ? { asks: analyticsAskWords(a), asked_at: iso(a.askedAt), note: a.askNote } : null,
      sent_back: a.sentBackNote,
    });
  },
};

export const revenueCreditTools: readonly Tool[] = [getRevenueTool, listWonDealsTool, listChannelsTool, previewChannelsTool, setChannelsTool, setResultsRulesTool];
