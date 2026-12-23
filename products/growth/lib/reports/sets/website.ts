import { sql } from "drizzle-orm";
import { OPS, type Card, type Facet, type Filter, type Op } from "@/lib/analytics/query";
import { websiteAnswer, websiteBreakdown, type Breakdown, type WebsiteQuestion } from "@/lib/analytics/website";
import { ESTIMATE_WORDS, SOME_VIEWS_ONLY } from "@/lib/analytics/words";
import type { WebsiteScope } from "@/lib/revenue/results";
import { WEBSITE_COPY } from "@/lib/revenue/words";
import type { DbOrTx } from "@/lib/db/client";
import type { ColumnDef, DatasetAsk, DatasetDef } from "../datasets";
import type { Answer, AnswerColumn, AnswerRow, Question } from "../query";

/**
 * Website: no SQL of its own. A report's question becomes one analytics question (`lib/analytics/website.ts`), so a
 * report and `get_website_results` cannot disagree. One grouping: the day, week or month, or one breakdown. Count is
 * visits.
 */

export const WEBSITE_MAP = {
  page: { facet: "page", breakdown: "page", card: "pages", count: "views" },
  source: { facet: "source", breakdown: "source", card: "sources", count: null },
  channel: { facet: "channel", breakdown: "channel", card: "sources", count: null },
  campaign: { facet: "campaign", breakdown: "campaign", card: "sources", count: null },
  event: { facet: "event", breakdown: "event", card: "events", count: "events" },
  country: { facet: "country", breakdown: "country", card: "countries", count: "views" },
  device: { facet: "device", breakdown: "device", card: "devices", count: "views" },
} as const satisfies Record<string, { facet: Facet; breakdown: Breakdown; card: Card; count: "views" | "events" | null }>;
type Mapped = keyof typeof WEBSITE_MAP;
const TIME = ["day", "week", "month"] as const;
type Time = (typeof TIME)[number];
const SITE_VALUE = /^(sit_[A-Za-z0-9]{16}|growth)$/;

export const WEBSITE_REFUSE = {
  group: "The Website dataset answers grouped: by the day, the week, the month, or one of page, source, channel, campaign, event, country or device.",
  oneGroup: "The Website dataset groups by one thing at a time.",
  filter: "Website's filters are is, is_not, contains or not_contains on page, source, channel, campaign, event, country or device, and site is one site's id (or growth).",
} as const;

const LABELS: Record<Mapped, string> = { page: "Page", source: "Source", channel: "Channel", campaign: "Campaign", event: "Action", country: "Country", device: "Device" };
const NONE = sql`NULL::text`;
const MEASURES: Record<string, string> = { count: "Visits", "sum:visitors": "Visitors", "sum:views": "Page views", "sum:events": "Actions" };

export function websiteQuestionOf(q: Pick<Question, "groupBy" | "filters" | "period" | "compare">): { question: WebsiteQuestion; by: Breakdown | Time } {
  const site = q.filters.find((f) => f.column === "site")?.values[0];
  const scope: WebsiteScope = !site ? { kind: "all" } : site === "growth" ? { kind: "growth" } : { kind: "site", siteId: site };
  const filters: Filter[] = q.filters.filter((f) => f.column !== "site").map((f) => ({ facet: WEBSITE_MAP[f.column as Mapped].facet, op: f.op as Op, values: [...f.values] }));
  const g = q.groupBy[0]!;
  return { question: { scope, period: q.period, compare: q.compare, filters }, by: (TIME as readonly string[]).includes(g) ? (g as Time) : WEBSITE_MAP[g as Mapped].breakdown };
}

function check(q: Question): string | null {
  if (q.groupBy.length === 0) return WEBSITE_REFUSE.group;
  if (q.groupBy.length > 1) return WEBSITE_REFUSE.oneGroup;
  for (const f of q.filters) {
    if (f.column === "site") {
      if (f.op !== "is" || f.values.length !== 1 || !SITE_VALUE.test(f.values[0]!)) return WEBSITE_REFUSE.filter;
    } else if (!(f.column in WEBSITE_MAP) || !(OPS as readonly string[]).includes(f.op)) return WEBSITE_REFUSE.filter;
  }
  return null;
}

interface Group {
  key: string;
  visits: number;
  visitors: number | null;
  views: number | null;
  events: number | null;
  before: { visits: number; visitors: number | null; views: number | null; events: number | null } | null;
}
const value = (m: string, g: Pick<Group, "visits" | "visitors" | "views" | "events">): number | null =>
  m === "count" ? g.visits : m === "sum:visitors" ? g.visitors : m === "sum:views" ? g.views : g.events;
const plus = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
const weekOf = (day: string) => {
  const t = Date.parse(`${day}T00:00:00Z`);
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
};

async function answer(dbx: DbOrTx, q: Question, ask: DatasetAsk): Promise<Answer> {
  const { question, by } = websiteQuestionOf(q);
  const a = await websiteAnswer(dbx, question, ask.now);
  const estimate = a.base.estimate !== "none";
  const g = q.groupBy[0]!;
  let groups: Group[];
  if (by === "day" || by === "week" || by === "month") {
    const fold = (day: string) => (by === "day" ? day : by === "week" ? weekOf(day) : `${day.slice(0, 7)}-01`);
    const map = new Map<string, Group>();
    a.byDay.forEach((d, i) => {
      const k = fold(d.day);
      const was = map.get(k) ?? { key: k, visits: 0, visitors: by === "day" && estimate ? 0 : null, views: null, events: null, before: a.beforeByDay ? { visits: 0, visitors: null, views: null, events: null } : null };
      was.visits += d.visits;
      if (was.visitors !== null) was.visitors += d.visitors;
      if (a.viewsByDay) was.views = (was.views ?? 0) + (a.viewsByDay[i] ?? 0);
      if (a.eventsByDay) was.events = (was.events ?? 0) + (a.eventsByDay[i] ?? 0);
      if (was.before) was.before.visits += a.beforeByDay?.[i] ?? 0;
      map.set(k, was);
    });
    groups = [...map.values()];
  } else {
    const kind = WEBSITE_MAP[g as Mapped];
    const shape = (r: { visits: number; visitors: number | null; count: number | null }) => ({
      visits: r.visits,
      visitors: estimate ? r.visitors : null,
      views: kind.count === "views" ? r.count : null,
      events: kind.count === "events" ? r.count : null,
    });
    const now = await websiteBreakdown(dbx, question, by, 10_000, ask.now, a.base);
    const then = ask.before ? new Map((await websiteBreakdown(dbx, { ...question, period: { from: ask.before.from, to: ask.before.to } }, by, 10_000, ask.now)).rows.map((r) => [r.name, shape(r)])) : null;
    groups = now.rows.map((r) => ({ key: r.name, ...shape(r), before: then ? (then.get(r.name) ?? { visits: 0, visitors: null, views: null, events: null }) : null }));
  }
  const time = (TIME as readonly string[]).includes(g);
  const s = q.sort;
  const sortValue = (x: Group): string | number | null => (s && s.by !== g ? value(s.by, x) : s ? x.key : time ? x.key : x.visits);
  const desc = s ? s.dir === "desc" : !time;
  groups.sort((x, y) => {
    const [a1, b1] = [sortValue(x), sortValue(y)];
    if (a1 === b1) return x.key.localeCompare(y.key);
    if (a1 === null) return 1;
    if (b1 === null) return -1;
    return (a1 < b1 ? -1 : 1) * (desc ? -1 : 1);
  });
  const LIMIT = 200;
  const shown = groups.slice(0, LIMIT);
  const folded = groups.slice(LIMIT);
  const cells = (label: string | null, x: Pick<Group, "visits" | "visitors" | "views" | "events">) => [label, ...q.measures.map((m) => value(m, x))];
  const beforeOf = (x: Group["before"]) => (x ? q.measures.map((m) => value(m, x)) : undefined);
  const row = (x: Group): AnswerRow => ({ cells: cells(x.key, x), keys: [x.key], ...(x.before ? { before: beforeOf(x.before) } : {}) });
  const other = folded.length
    ? [{ cells: cells(null, folded.reduce((t, x) => ({ visits: t.visits + x.visits, visitors: null, views: plus(t.views, x.views), events: plus(t.events, x.events) }), { visits: 0, visitors: null as number | null, views: null as number | null, events: null as number | null })), keys: [null], groups: folded.length }]
    : [];
  // The totals row is the layer's own band: visitors told apart once over the period, not added from the groups.
  const band = a.filtered ?? { visitors: a.base.band.visitors, visits: a.base.band.visits, pageViews: a.base.band.pageViews };
  const events = g === "event" || (time && a.eventsByDay) ? groups.reduce((t, x) => t + (x.events ?? 0), 0) : null;
  const totals: AnswerRow[] = [
    {
      cells: cells(null, { visits: band.visits, visitors: estimate ? band.visitors : null, views: band.pageViews, events }),
      ...(a.before ? { before: q.measures.map((m) => value(m, { visits: a.before!.visits, visitors: estimate ? a.before!.visitors : null, views: a.before!.pageViews, events: null })) } : {}),
    },
  ];
  const basis = question.scope.kind === "growth" ? WEBSITE_COPY.growthPagesWords : a.base.estimate === "all" ? ESTIMATE_WORDS : a.base.estimate === "some" ? `${ESTIMATE_WORDS} ${SOME_VIEWS_ONLY}` : WEBSITE_COPY.words;
  const card: Card = time ? "by_day" : WEBSITE_MAP[g as Mapped].card;
  const reach = [...new Set([a.reach.band, a.reach[card]].filter((w): w is string => !!w))];
  const columns: AnswerColumn[] = [
    { id: g, label: time ? { day: "Day", week: "Week", month: "Month" }[g as Time] : LABELS[g as Mapped], type: time ? "day" : "text", role: "group" },
    ...q.measures.map((m) => ({ id: m, label: MEASURES[m]!, type: m === "count" ? ("count" as const) : ("number" as const), role: "measure" as const })),
  ];
  return {
    dataset: "website",
    rowWords: websiteDataset.rowWords,
    range: a.range,
    compareRange: a.compared,
    columns,
    rows: shown.map(row),
    other,
    totals,
    next: null,
    money: false,
    words: [basis, ...reach, ...((by === "week" || by === "month") && q.measures.includes("sum:visitors") ? [WEBSITE_WORDS.visitorsByWeek] : [])],
  };
}

export const WEBSITE_WORDS = {
  visitorsByWeek: "Visitors are told apart day by day: by week or month they are left out of each row, and the totals row counts each visitor once.",
} as const;

const facetColumn = (id: Mapped): ColumnDef => ({ id, label: LABELS[id], type: "text", expr: NONE, group: true });

export const websiteDataset: DatasetDef = {
  id: "website",
  name: "Website",
  about: "The company's sites' visits, visitors, page views and actions, as Website counts them.",
  rowWords: "One row a day, week or month of the sites' visits, or one page, source, channel, campaign, action, country or device of them.",
  personLevel: false,
  manageOnly: false,
  // Never compiled: the dataset answers through analytics' layer (`answer`).
  from: sql`(SELECT NULL) w`,
  time: { day: sql`NULL::date` },
  dayLabel: "Day",
  key: NONE,
  columns: [
    ...(Object.keys(WEBSITE_MAP) as Mapped[]).map(facetColumn),
    { id: "site", label: "Site", type: "text", expr: NONE },
    { id: "visitors", label: "Visitors", type: "number", expr: sql`NULL::numeric`, aggs: ["sum"] },
    { id: "views", label: "Page views", type: "number", expr: sql`NULL::numeric`, aggs: ["sum"] },
    { id: "events", label: "Actions", type: "number", expr: sql`NULL::numeric`, aggs: ["sum"] },
  ],
  starts: { columns: ["day", "count", "sum:visitors"], sort: "day" },
  check,
  answer,
};
