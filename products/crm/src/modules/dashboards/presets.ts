import type { ReportQueryInput } from "@/modules/reporting/report-query";
import { RATE_PRESETS, rateQuery } from "./rates";
import type { Viz, Width } from "./spec";

/**
 * The gallery's ready-made report widgets: every report a template uses, also
 * offered alone. Each is an ordinary report widget once added, so it can be
 * renamed, resized or rebuilt like one somebody made by hand.
 *
 * English here rather than message keys, like the catalogue's labels: the MCP
 * process carries no message files, and `list_dashboards` offers these too.
 */
export interface Preset {
  key: string;
  title: string;
  description: string;
  w: Width;
  config: { query: ReportQueryInput; viz: Viz; ownPeriod?: boolean };
}

const open = [{ field: "status", op: "is" as const, value: "open" }];

export const PRESETS = [
  {
    key: "deals_by_stage",
    title: "Open deals by stage",
    description: "How many open deals sit in each stage of one pipeline, in stage order.",
    w: 6,
    config: { query: { object: "deal", groupBy: { field: "stageId" }, filters: open, sort: "natural" }, viz: "bar" },
  },
  {
    key: "open_deals_by_owner",
    title: "Open deals by owner",
    description: "How many open deals each person holds.",
    w: 6,
    config: { query: { object: "deal", groupBy: { field: "ownerId" }, filters: open }, viz: "bar" },
  },
  {
    key: "open_value_by_owner",
    title: "Open value by owner",
    description: "What each person's open deals are worth, in one currency.",
    w: 6,
    config: {
      query: { object: "deal", measure: { fn: "sum", field: "valueCentimes" }, groupBy: { field: "ownerId" }, filters: open },
      viz: "bar",
    },
  },
  {
    key: "won_value_by_month",
    title: "Won value by month",
    description: "What was won each month this year, in one currency.",
    w: 6,
    config: {
      query: {
        object: "deal",
        measure: { fn: "sum", field: "valueCentimes" },
        groupBy: { field: "wonAt", bucket: "month" },
        dateRange: { field: "wonAt", preset: "this_year" },
      },
      viz: "column",
      ownPeriod: true,
    },
  },
  {
    key: "avg_idle_days_by_owner",
    title: "Average idle days by owner",
    description: "How long each person's open deals have gone without activity, on average.",
    w: 6,
    config: {
      query: { object: "deal", measure: { fn: "avg", field: "idleDays" }, groupBy: { field: "ownerId" }, filters: open },
      viz: "bar",
    },
  },
  {
    key: "deals_won",
    title: "Deals won",
    description: "How many deals were won in the period.",
    w: 3,
    config: { query: { object: "deal", dateRange: { field: "wonAt", preset: "this_month" } }, viz: "number" },
  },
  {
    key: "leads_captured",
    title: "Leads captured",
    description: "How many leads arrived in the period.",
    w: 3,
    config: { query: { object: "lead", dateRange: { field: "createdAt", preset: "this_month" } }, viz: "number" },
  },
  {
    key: "leads_by_week",
    title: "Leads by week",
    description: "Leads arriving each week of the period.",
    w: 6,
    config: {
      query: {
        object: "lead",
        groupBy: { field: "createdAt", bucket: "week" },
        dateRange: { field: "createdAt", preset: "this_month" },
      },
      viz: "line",
    },
  },
  {
    key: "leads_by_stage",
    title: "Leads by stage",
    description: "Where every lead stands now, in stage order.",
    w: 6,
    config: { query: { object: "lead", groupBy: { field: "status" }, sort: "natural" }, viz: "bar" },
  },
  {
    key: "leads_by_source",
    title: "Leads by lead source",
    description: "Leads that arrived in the period, by where they came from.",
    w: 6,
    config: {
      query: { object: "lead", groupBy: { field: "leadSource" }, dateRange: { field: "createdAt", preset: "this_month" } },
      viz: "bar",
    },
  },
  {
    key: "disqualify_reasons",
    title: "Disqualify reasons",
    description: "Leads disqualified in the period, by reason.",
    w: 6,
    config: {
      query: {
        object: "lead",
        groupBy: { field: "disqualifiedReasonCode" },
        dateRange: { field: "disqualifiedAt", preset: "this_month" },
      },
      viz: "bar",
    },
  },
  {
    key: "activities_by_rep",
    title: "Activities by rep this week",
    description: "Everything logged this week, by who logged it.",
    w: 6,
    config: {
      query: { object: "activity", groupBy: { field: "actorUserId" }, dateRange: { field: "occurredAt", preset: "this_week" } },
      viz: "bar",
      ownPeriod: true,
    },
  },
  {
    key: "activities_by_week",
    title: "Activities by week",
    description: "Everything logged each week of the period.",
    w: 6,
    config: {
      query: {
        object: "activity",
        groupBy: { field: "occurredAt", bucket: "week" },
        dateRange: { field: "occurredAt", preset: "this_month" },
      },
      viz: "column",
    },
  },
  {
    key: "calls_by_outcome",
    title: "Calls by outcome",
    description: "Calls in the period, by how each one ended.",
    w: 6,
    config: {
      query: { object: "call", groupBy: { field: "outcome" }, dateRange: { field: "startedAt", preset: "this_month" } },
      viz: "bar",
    },
  },
  {
    key: "open_tasks_by_owner",
    title: "Open tasks by owner",
    description: "Tasks not yet done, by who owns them.",
    w: 6,
    config: {
      query: { object: "task", groupBy: { field: "ownerId" }, filters: [{ field: "status", op: "is", value: "open" }] },
      viz: "bar",
    },
  },
  {
    key: "overdue_tasks_by_owner",
    title: "Overdue tasks by owner",
    description: "Tasks past their due time, by who owns them.",
    w: 6,
    config: {
      query: { object: "task", groupBy: { field: "ownerId" }, filters: [{ field: "status", op: "is", value: "overdue" }] },
      viz: "bar",
    },
  },
  {
    key: "overdue_tasks",
    title: "Overdue tasks",
    description: "How many tasks are past their due time.",
    w: 3,
    config: { query: { object: "task", filters: [{ field: "status", op: "is", value: "overdue" }] }, viz: "number" },
  },
  {
    key: "activities_this_week",
    title: "Activities this week",
    description: "How many activities were logged this week.",
    w: 3,
    config: { query: { object: "activity", dateRange: { field: "occurredAt", preset: "this_week" } }, viz: "number", ownPeriod: true },
  },
  {
    key: "won_value_this_quarter",
    title: "Won value this quarter",
    description: "What was won this quarter, per currency.",
    w: 3,
    config: {
      query: {
        object: "deal",
        measure: { fn: "sum", field: "valueCentimes" },
        dateRange: { field: "wonAt", preset: "this_quarter" },
      },
      viz: "number",
      ownPeriod: true,
    },
  },
  // Sales numbers read at a standup, each an ordinary report widget (Anselm,
  // "first build it as a preset... If the engine can't express it,
  // add the missing piece to the engine"). Until then they were builtins; a
  // stored one is read as its preset here (`upgradeRetiredWidget`).
  {
    key: "total_dials",
    title: "Total dials",
    description: "Every outbound call in the period.",
    w: 3,
    config: {
      query: { object: "call", filters: [{ field: "direction", op: "is", value: "outbound" }], dateRange: { field: "startedAt", preset: "this_month" } },
      viz: "number",
    },
  },
  {
    key: "outreach_calls",
    title: "Outreach calls",
    description: "Outbound calls to a person on the outreach side when called: a lead not yet booked or on an opportunity.",
    w: 3,
    config: {
      query: {
        object: "call",
        filters: [
          { field: "direction", op: "is", value: "outbound" },
          { field: "side", op: "is", value: "outreach" },
        ],
        dateRange: { field: "startedAt", preset: "this_month" },
      },
      viz: "number",
    },
  },
  {
    key: "emails_sent",
    title: "Emails sent",
    description: "Every email sent from Fennec or synced from a mailbox as sent in the period, each once, by who sent it.",
    w: 3,
    config: {
      query: {
        object: "activity",
        measure: { fn: "distinct", field: "message" },
        filters: [{ field: "emailSent", op: "is", value: true }],
        ownerField: "sentBy",
        dateRange: { field: "occurredAt", preset: "this_month" },
      },
      viz: "number",
    },
  },
  {
    key: "opportunities_created",
    title: "Opportunities created",
    description: "Opportunities opened in the period.",
    w: 3,
    config: { query: { object: "deal", dateRange: { field: "createdAt", preset: "this_month" } }, viz: "number" },
  },
  {
    key: "new_pipeline",
    title: "New pipeline generated",
    description: "The value of the opportunities opened in the period, per currency.",
    w: 3,
    config: {
      query: { object: "deal", measure: { fn: "sum", field: "valueCentimes" }, dateRange: { field: "createdAt", preset: "this_month" } },
      viz: "number",
    },
  },
  {
    key: "total_open_pipeline",
    title: "Total open pipeline",
    description: "Every open opportunity now, per currency.",
    w: 3,
    config: { query: { object: "deal", measure: { fn: "sum", field: "valueCentimes" }, filters: open }, viz: "number" },
  },
  {
    key: "closing_this_quarter",
    title: "Pipeline expected to close this quarter",
    description: "Open opportunities whose expected close falls in this quarter, per currency.",
    w: 3,
    config: {
      query: {
        object: "deal",
        measure: { fn: "sum", field: "valueCentimes" },
        filters: open,
        dateRange: { field: "expectedClose", preset: "this_quarter" },
      },
      viz: "number",
      ownPeriod: true,
    },
  },
  // The last four standup builtins, on the touch and meeting record types (REP-01, Corwin): each counts what the Overview does.
  {
    key: "net_new_leads",
    title: "Net new leads added",
    description: "Leads first touched in the period, by outreach: the Overview's net-new leads processed.",
    w: 3,
    config: {
      query: {
        object: "touch",
        filters: [
          { field: "firstTouch", op: "is", value: true },
          { field: "side", op: "is", value: "outreach" },
        ],
        dateRange: { field: "at", preset: "this_month" },
      },
      viz: "number",
    },
  },
  {
    key: "prospects_contacted",
    title: "Unique prospects contacted",
    description: "People touched in the period on the channels counted as outreach, each once: the Overview's people approached.",
    w: 3,
    config: {
      query: {
        object: "touch",
        measure: { fn: "distinct", field: "person" },
        filters: [
          { field: "outreachChannel", op: "is", value: true },
          { field: "side", op: "is_not", value: "unattributed" },
        ],
        dateRange: { field: "at", preset: "this_month" },
      },
      viz: "number",
    },
  },
  {
    key: "meetings_booked",
    title: "Meetings booked",
    description: "Meetings booked in the period, whenever they sit, each once.",
    w: 3,
    config: {
      query: { object: "meeting", measure: { fn: "distinct", field: "meeting" }, dateRange: { field: "bookedAt", preset: "this_month" } },
      viz: "number",
    },
  },
  {
    key: "meetings_held",
    title: "Meetings held",
    description: "Meetings that sat in the period, each once.",
    w: 3,
    config: {
      query: {
        object: "meeting",
        measure: { fn: "distinct", field: "meeting" },
        filters: [{ field: "outcome", op: "is", value: "sat" }],
        dateRange: { field: "scheduledAt", preset: "this_month" },
      },
      viz: "number",
    },
  },
] as const satisfies readonly Preset[];

export type PresetKey = (typeof PRESETS)[number]["key"];

/** Each named rate by rep, side by side (Bastian: "compare connection and meeting conversion rates"). */
export const RATE_WIDGETS: readonly Preset[] = RATE_PRESETS.map((rate) => ({
  key: `${rate.key}_by_rep`,
  title: `${rate.title} by rep`,
  description: rate.description,
  w: 6,
  config: { query: rateQuery(rate, { field: "ownerId" }), viz: "bar" },
}));

export function presetByKey(key: string): Preset | undefined {
  return [...(PRESETS as readonly Preset[]), ...RATE_WIDGETS].find((p) => p.key === key);
}

/** Builtins that are report widgets now, each read as the preset of its name. */
export const RETIRED_BUILTINS = [
  "total_dials",
  "emails_sent",
  "opportunities_created",
  "new_pipeline",
  "total_open_pipeline",
  "closing_this_quarter",
  "net_new_leads",
  "prospects_contacted",
  "meetings_booked",
  "meetings_held",
] as const satisfies readonly PresetKey[];

/**
 * A stored widget naming a retired builtin, read as that preset's report
 * widget, its id, title, width and tab kept: a dashboard or an Overview that
 * held one loses nothing, and an agent that sends one still gets the number.
 * Anything else is returned as it came.
 */
export function upgradeRetiredWidget(raw: unknown): unknown {
  if (!raw || typeof raw !== "object") return raw;
  const { config, ...rest } = raw as { kind?: unknown; config?: { builtin?: unknown } };
  const id = config?.builtin;
  if (rest.kind !== "builtin" || !(RETIRED_BUILTINS as readonly unknown[]).includes(id)) return raw;
  return { ...rest, kind: "report", config: presetByKey(id as string)!.config };
}
