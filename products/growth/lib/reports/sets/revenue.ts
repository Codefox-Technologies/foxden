import { sql, type SQL } from "drizzle-orm";
import { channelCase, loadChannels, touchColumns } from "@/lib/revenue/channels";
import { countedDay } from "@/lib/revenue/costs";
import { getRevenueSettings } from "@/lib/revenue/rules";
import type { DatasetDef } from "../datasets";
import type { Question } from "../query";

const MODELS = ["first", "last", "linear"] as const;

export const REVENUE_DATASET_REFUSE = {
  model: "Revenue reads one credit model at a time: filter model is first, last or linear, or leave it to the company's default.",
} as const;

/**
 * The rows Revenue reads for one credit model: each touch's share of a won deal (`deal_credit`) on the day it was
 * won, and each cost spread evenly over the days it counts (`countedDay`: a recorded cost not where ad spend read
 * from a platform covers its channel), as Results pro-rates it. Money is hundredths of each row's own currency. A
 * cost carries the question's model too, so a `model is` filter keeps every cost.
 */
function fromOf(channel: SQL, model: string): SQL {
  return sql`(
      SELECT 'credit'::text AS kind, c.deal_id || ':' || c.touch_id AS id, w.won_at AS at, ${channel} AS channel_id, t.source, t.campaign, t.kind AS touch_kind, c.model,
             NULL::text AS cost_kind, w.currency, c.value_minor AS money, w.id AS deal_id
        FROM deal_credit c JOIN fennec_deals w ON w.id = c.deal_id JOIN touches t ON t.id = c.touch_id
       WHERE c.model = ${model} AND w.status = 'won' AND w.won_at IS NOT NULL AND NOT w.is_test AND w.gone_at IS NULL
      UNION ALL
      SELECT 'cost', mc.id || ':' || gs.day::date, (gs.day::date::timestamp AT TIME ZONE 'UTC'), mc.channel_id, NULL, mc.campaign_slug, NULL, ${model}::text,
             mc.source, mc.currency, mc.amount_minor::numeric / (mc.to_day - mc.from_day + 1), NULL
        FROM marketing_costs mc CROSS JOIN LATERAL generate_series(mc.from_day::timestamp, mc.to_day::timestamp, interval '1 day') AS gs(day)
       WHERE mc.removed_at IS NULL AND ${countedDay("mc", sql`gs.day::date`)}
    ) x
    LEFT JOIN channels ch ON ch.id = x.channel_id
    LEFT JOIN fennec_deals d ON d.id = x.deal_id
    LEFT JOIN fennec_stage_names st ON st.kind = 'deal_stage' AND st.id = d.stage_id`;
}

function check(q: Question): string | null {
  const m = q.filters.filter((f) => f.column === "model");
  if (m.length > 1 || (m[0] && (m[0].op !== "is" || m[0].values.length !== 1 || !(MODELS as readonly string[]).includes(m[0].values[0]!)))) return REVENUE_DATASET_REFUSE.model;
  return null;
}

/**
 * Revenue, for managers only (the revenue eye). A channel is worked out by the company's channel rules at the moment
 * of the question, so the entry is made for each question (`prepare`). Deals name companies: a report listing or
 * grouping by one never leaves Growth.
 */
export const revenueDataset: DatasetDef = {
  id: "revenue",
  name: "Revenue",
  about: "One row a touch's share of a won deal, or a day of a cost: for people with the revenue eye.",
  rowWords: "One row a touch's share of a won deal under one credit model, on the day it was won, or one day of a cost spread over its days. Money is each currency's own.",
  personLevel: true,
  manageOnly: true,
  from: fromOf(sql`NULL::text`, "linear"),
  time: { at: sql`x.at` },
  dayLabel: "Won or spent",
  key: sql`(x.kind || ':' || x.id)`,
  columns: [
    { id: "kind", label: "What", type: "text", expr: sql`x.kind`, group: true, values: ["credit", "cost"] },
    { id: "channel", label: "Channel", type: "text", expr: sql`ch.name`, key: sql`x.channel_id`, group: true },
    { id: "source", label: "Source", type: "text", expr: sql`x.source`, group: true },
    { id: "campaign", label: "Campaign", type: "text", expr: sql`x.campaign`, group: true },
    { id: "touch_kind", label: "Kind of touch", type: "text", expr: sql`x.touch_kind`, group: true },
    { id: "model", label: "Credit model", type: "text", expr: sql`x.model`, values: MODELS },
    { id: "cost_kind", label: "Cost entered", type: "text", expr: sql`x.cost_kind`, group: true, values: ["manual", "paid"] },
    { id: "stage", label: "Deal stage at win", type: "text", expr: sql`st.name`, key: sql`d.stage_id`, group: true },
    { id: "deal", label: "Deal", type: "text", expr: sql`d.title`, key: sql`d.id`, person: true },
    { id: "company", label: "Company", type: "text", expr: sql`d.company_name`, group: true, person: true },
    { id: "currency", label: "Currency", type: "text", expr: sql`x.currency`, group: true },
    // Won and spent are two figures, never one: a sum over both would add income to spend.
    { id: "won", label: "Won", type: "money", expr: sql`CASE WHEN x.kind = 'credit' THEN x.money END`, currency: sql`x.currency`, aggs: ["sum", "avg"] },
    { id: "spent", label: "Spent", type: "money", expr: sql`CASE WHEN x.kind = 'cost' THEN x.money END`, currency: sql`x.currency`, aggs: ["sum", "avg"] },
  ],
  starts: { columns: ["day", "kind", "channel", "won", "spent"], sort: "day" },
  check,
  async prepare(dbx, q) {
    const model = q.filters.find((f) => f.column === "model")?.values[0] ?? (await getRevenueSettings(dbx)).defaultModel;
    return { ...revenueDataset, from: fromOf(channelCase(await loadChannels(dbx), touchColumns("t")), model) };
  },
};
