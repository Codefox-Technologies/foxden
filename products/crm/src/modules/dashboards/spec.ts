import { z } from "zod/v3";
import { move } from "@/lib/reorder";
import { VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { COUNTRY_KEYS } from "@/common/countries";
import { PERIOD_PRESETS, reportDay, reportQuerySchema } from "@/modules/reporting/report-query";
import { MAIN_STEPS } from "@/modules/milestones/steps";
import { upgradeRetiredWidget } from "./presets";
import { isSalesBuiltin, salesFamily, startSteps } from "./sales-cycle";

/**
 * What a dashboard is made of, as it is saved and sent: pure zod and no
 * database, so the builder, the service and the MCP tools agree on one shape
 * (Bastian's PRD, section 6, "What configurable means").
 *
 * Widgets are parsed one at a time (`parseWidgets`): a widget that no longer
 * parses, because a builtin was retired or a query names something this
 * instance dropped, is kept as it was and shown as unavailable, so a save never
 * loses somebody's work.
 */

export const MAX_WIDGETS = 24;

/** Of twelve columns on a wide screen; every widget is full width on a phone. */
export const WIDTHS = [3, 4, 6, 8, 12] as const;
export type Width = (typeof WIDTHS)[number];

/** The four sizes people choose from, and the width each saves. Small is 3 or 4 columns. */
export const SIZES = ["small", "medium", "large", "full"] as const;
export type Size = (typeof SIZES)[number];
export const SIZE_WIDTH: Record<Size, Width> = { small: 4, medium: 6, large: 8, full: 12 };

export function sizeOf(w: Width): Size {
  return w <= 4 ? "small" : w === 6 ? "medium" : w === 8 ? "large" : "full";
}

/**
 * Where a drag of a widget's right edge lands: the nearest of the four sizes
 * to the columns it was dragged across (Corwin: drag to resize).
 */
export function snapWidth(columns: number): Width {
  return SIZES.map((size) => SIZE_WIDTH[size]).reduce((best, w) => (Math.abs(w - columns) < Math.abs(best - columns) ? w : best));
}

/**
 * How a report widget draws its result. A pie is a whole in its parts; a list
 * is the records themselves, newest first or by `orderBy`, `query.limit` of
 * them (Corwin: dashboards catch up with Twenty).
 */
export const VIZ = ["number", "funnel", "bar", "pie", "column", "line", "table", "list"] as const;
export type Viz = (typeof VIZ)[number];

/**
 * The ready-made panels a dashboard can hold: today's dashboard, one panel
 * each, and the Sales cycle numbers (`sales-cycle.ts`). `builtins.ts` runs
 * them. A new builtin is a row here and one there.
 */
export const BUILTIN_IDS = [
  "closed_revenue",
  "win_rate",
  "avg_deal_size",
  "team_attainment",
  "open_pipeline",
  "weighted_pipeline",
  "claude_pipeline",
  "top_of_funnel",
  "connect_rate",
  "pipeline_by_stage",
  "weighted_two_ways",
  "revenue_forecast",
  "team_target",
  "rep_targets",
  "team_insights",
  "riskiest_deals",
  "pipeline_conversion",
  "sales_funnel",
  "route_steps",
  "ways_out",
  "booked_to_sat",
  "meeting_activity",
  "meetings_now",
  // The standup number that is maths against a target (`standup.ts`); the
  // rest are report widgets (presets.ts, Anselm Corwin).
  "pipeline_coverage",
  // What the outreach led to (Bastian, Corwin's 30-day rule).
  "outreach_to_pipeline",
  "outreach_funnel",
  "outreach_by_rep",
  "outreach_by_source",
] as const;
export type BuiltinId = (typeof BUILTIN_IDS)[number];

/**
 * Which of `params`' pipeline, targetPeriod and limit each builtin reads
 * (`builtins.ts`), so a card's Configure panel offers only those (Corwin,
 * "no fake options"). The Sales cycle builtins' own params are
 * `sales-cycle.ts`'s.
 */
export const BUILTIN_PARAMS: Partial<Record<BuiltinId, ReadonlyArray<"pipeline" | "targetPeriod" | "limit">>> = {
  open_pipeline: ["pipeline"],
  weighted_pipeline: ["pipeline"],
  claude_pipeline: ["pipeline"],
  pipeline_by_stage: ["pipeline"],
  weighted_two_ways: ["pipeline"],
  pipeline_conversion: ["pipeline"],
  team_attainment: ["targetPeriod"],
  team_target: ["targetPeriod"],
  rep_targets: ["targetPeriod"],
  riskiest_deals: ["limit"],
};

/** The dashboard's periods: the engine's own (REP-14), or any two dates. */
export const DASHBOARD_RANGES = [...PERIOD_PRESETS, "custom"] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];
export const DEFAULT_RANGE: DashboardRange = "this_month";

const id = z.string().regex(/^wdg_[0-9a-z]{1,40}$/, "a widget id is wdg_ and up to 40 lowercase letters and digits");
const tabId = z.string().regex(/^tab_[0-9a-z]{1,40}$/, "a tab id is tab_ and up to 40 lowercase letters and digits");
/** The tab a widget sits on; none, or a tab that is gone, is the first. */
const tab = tabId.optional();
const title = z.string().trim().min(1, "give the widget a title").max(80, "a title is at most 80 characters");
const width = z.union([z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12)], {
  errorMap: () => ({ message: "w is 3, 4, 6, 8 or 12 columns" }),
});

const reportConfig = z
  .object({
    query: reportQuerySchema,
    viz: z.enum(VIZ),
    /** Keep the query's own period instead of the dashboard's. */
    ownPeriod: z.boolean().optional(),
    /** A list's order: a date or number field, latest or highest first. Newest first without it. */
    orderBy: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const { groupBy, splitBy, measure } = config.query;
    const wrong = (message: string, path = "viz") => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if ((config.viz === "number" || config.viz === "list") && groupBy) {
      wrong(`a ${config.viz} ${config.viz === "list" ? "shows records" : "shows one figure"}: leave groupBy out`);
    }
    if (config.viz === "line" && !groupBy?.bucket) wrong("a line is over time: group by a date with a bucket");
    if ((config.viz === "bar" || config.viz === "funnel" || config.viz === "pie") && (!groupBy || groupBy.bucket)) {
      wrong(`a ${config.viz} shows groups: group by a field, not a date bucket`);
    }
    // A slice is a share of the whole, and averages add up to no whole.
    if (config.viz === "pie" && measure && measure.fn !== "count" && measure.fn !== "sum") wrong("a pie shares out a whole: count, or sum a field");
    if (config.viz === "column" && !groupBy) wrong("columns need a groupBy");
    // A rate is each group's own share: no records to list, no steps to fall through.
    if (measure?.fn === "rate" && (config.viz === "list" || config.viz === "funnel")) wrong("a rate is drawn as a number, bars, columns, a line or a table");
    if (splitBy && config.viz !== "column" && config.viz !== "table") wrong("a second grouping is drawn as stacked columns or a table");
    if (config.orderBy && config.viz !== "list") wrong("orderBy orders a list", "orderBy");
  });

const builtinConfig = z
  .object({
    builtin: z.enum(BUILTIN_IDS, {
      errorMap: () => ({ message: "not a builtin this Fennec has: list_dashboards names them" }),
    }),
    params: z
      .object({
        /** A pipeline's slug, for the panels that read one pipeline; the default one otherwise. */
        pipeline: z.string().trim().min(1).max(80).optional(),
        targetPeriod: z.enum(["month", "quarter", "year"]).optional(),
        limit: z.number().int().min(1).max(20).optional(),
        /** A Sales cycle builtin: how it is drawn, its first way unless this says another. */
        viz: z.enum(VIZ).optional(),
        /** A Sales cycle builtin drawn as a single number or a line: which of its numbers. */
        number: z.string().trim().min(1).max(40).optional(),
        /** A Sales cycle builtin's own period instead of the dashboard's. */
        range: z.enum(DASHBOARD_RANGES).exclude(["custom"]).optional(),
        /** A Funnel number's group: the companies whose first such step falls in the period. */
        startStep: z.enum(MAIN_STEPS).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    const params = config.params ?? {};
    const { viz, number, range, startStep } = params;
    const wrong = (key: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["params", key], message });
    if (!isSalesBuiltin(config.builtin)) {
      const sales = (["viz", "number", "range", "startStep"] as const).find((key) => params[key] !== undefined);
      if (sales) wrong(sales, "viz, number, range and startStep are for the Sales cycle builtins");
      return;
    }
    const family = salesFamily(config.builtin);
    if (viz !== undefined && !family.viz.includes(viz)) wrong("viz", `${config.builtin} is drawn as ${family.viz.join(", ")}`);
    // A pipeline's own step is data, so the run says whether it is one (`steps`).
    if (number !== undefined && !family.numbers.includes(number) && !family.steps) {
      wrong("number", `${config.builtin} holds ${family.numbers.join(", ")}`);
    }
    if (range !== undefined && family.kind === "now") wrong("range", `${config.builtin} counts now, whatever the period`);
    if (startStep !== undefined) {
      const steps = startSteps(config.builtin);
      const at = (step: string) => (MAIN_STEPS as readonly string[]).indexOf(step);
      if (!steps.includes(startStep)) {
        wrong("startStep", steps.length > 0 ? `${config.builtin} starts its group at ${steps.join(", ")}` : `${config.builtin} is not a Funnel number`);
      } else if (number !== undefined && at(number) >= 0 && at(number) < at(startStep)) {
        // The funnel's steps begin where its group does.
        wrong("number", `${number} comes before ${startStep}, where the group starts`);
      }
    }
  });

// A retired builtin is read as its report widget (presets.ts), wherever a widget is parsed.
export const widgetSchema = z.preprocess(upgradeRetiredWidget, z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("report"), title, w: width, tab, config: reportConfig }).strict(),
  z.object({ id, kind: z.literal("builtin"), title, w: width, tab, config: builtinConfig }).strict(),
  z
    .object({ id, kind: z.literal("text"), title, w: width, tab, config: z.object({ text: z.string().trim().min(1).max(2000) }).strict() })
    .strict(),
]));
export type Widget = z.infer<typeof widgetSchema>;
export type ReportWidget = Extract<Widget, { kind: "report" }>;
export type BuiltinWidget = Extract<Widget, { kind: "builtin" }>;

/** A stored widget that no longer parses: kept as it was, with why. */
export interface UnparsedWidget {
  kind: "unparsed";
  id: string | null;
  title: string;
  w: Width;
  tab?: string;
  raw: unknown;
  error: string;
}

/**
 * A dashboard's tabs, in order (Corwin). None is one page, as every
 * dashboard was before tabs; each widget names the tab it sits on.
 */
export const MAX_TABS = 12;
export const tabsSchema = z
  .array(
    z
      .object({
        id: tabId,
        name: z.string().trim().min(1, "give the tab a name").max(40, "a tab's name is at most 40 characters"),
      })
      .strict(),
  )
  .max(MAX_TABS, `a dashboard has at most ${MAX_TABS} tabs`)
  .superRefine((tabs, ctx) => {
    const seen = new Set<string>();
    tabs.forEach((t, i) => {
      if (seen.has(t.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "id"], message: `${t.id} is used twice` });
      seen.add(t.id);
    });
  });
export type Tab = z.infer<typeof tabsSchema>[number];

/** Stored tabs that no longer parse are no tabs: every widget is then on the one page, nothing lost. */
export function parseTabs(raw: unknown): Tab[] {
  const parsed = tabsSchema.safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** The tab a widget is drawn on: the one it names while the dashboard has it, else the first; null without tabs. */
export function tabOf(tabs: readonly Tab[], widgetTab: unknown): string | null {
  if (tabs.length === 0) return null;
  return tabs.find((t) => t.id === widgetTab)?.id ?? tabs[0]!.id;
}

/**
 * A tab moved one place left (-1) or right (+1) (Corwin), each widget
 * first pinned to the tab it is on: one that names no tab sits on the first,
 * so without the pin, moving another tab to the front would take it along.
 */
export function moveTab<W extends Record<string, unknown>>(
  tabs: readonly Tab[],
  widgets: readonly W[],
  id: string,
  by: -1 | 1,
): { tabs: Tab[]; widgets: W[] } {
  const from = tabs.findIndex((t) => t.id === id);
  return { tabs: move(tabs, from, from + by), widgets: widgets.map((w) => ({ ...w, tab: tabOf(tabs, w.tab) })) };
}

/** One value, or several together (Bastian: "for a few reps in isolation"). */
const oneOrMore = <T extends z.ZodTypeAny>(one: T, max: number) => z.union([one, z.array(one).min(1).max(max)]);

export const dashboardFiltersSchema = z
  .object({
    range: z.enum(DASHBOARD_RANGES).optional(),
    /** Both days counted, for a custom range. */
    from: reportDay.optional(),
    to: reportDay.optional(),
    /** "anyone" (the default), "me", a user id, or a few of "me" and user ids together. */
    owner: oneOrMore(z.string().trim().min(1).max(64), 30).optional(),
    /** One value of the workspace's lead source list, or several. */
    leadSource: oneOrMore(z.string().trim().min(1).max(200), 50).optional(),
    /** Countries (ISO codes, or unknown), any of them (Bastian: "see calls made in the UK"). */
    country: z
      .array(z.string().refine((code) => COUNTRY_KEYS.includes(code), "send ISO country codes (GB, ZA…) or unknown"))
      .min(1)
      .max(COUNTRY_KEYS.length)
      .optional(),
    /** A call's dialer campaign, for the call widgets. */
    campaign: z.string().trim().min(1).max(200).optional(),
    /** An industry (the Vertical field), for the leads, contacts and companies. */
    industry: z.string().trim().min(1).max(200).optional(),
    /** Show each number against the period before. */
    compare: z.boolean().optional(),
    /** A pipeline's slug, for the panels and reports that read one. */
    pipeline: z.string().trim().min(1).max(80).optional(),
    currency: z
      .string()
      .regex(/^[A-Za-z]{3}$/, "send a three-letter currency code")
      .transform((code) => code.toUpperCase())
      .optional(),
  })
  .strict()
  .superRefine((filters, ctx) => {
    if (filters.range === "custom" && !(filters.from && filters.to)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["from"], message: "a custom range needs from and to (YYYY-MM-DD)" });
    } else if (filters.from && filters.to && filters.from > filters.to) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["to"], message: `${filters.to} is before ${filters.from}` });
    }
  });
export type DashboardFilters = z.infer<typeof dashboardFiltersSchema>;

export const dashboardNameSchema = z
  .string({ required_error: "give the dashboard a name" })
  .trim()
  .min(1, "give the dashboard a name")
  .max(80, "a name is at most 80 characters");

/** Zod's issues as `path: message`, up to three, so the sentence says what to change. */
export function issuesText(error: z.ZodError, root: string): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${[root, ...issue.path].filter((p) => p !== "").join(".")}: ${issue.message}`)
    .join("; ");
}

/**
 * A stored widget list, a widget at a time: what parses is a widget, what does
 * not is kept beside it with the reason. Never throws.
 */
export function parseWidgets(raw: unknown): Array<Widget | UnparsedWidget> {
  if (!Array.isArray(raw)) return [];
  return raw.map((item, i) => {
    const parsed = widgetSchema.safeParse(item);
    if (parsed.success) return parsed.data;
    const obj = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const w = (WIDTHS as readonly unknown[]).includes(obj.w) ? (obj.w as Width) : 12;
    return {
      kind: "unparsed" as const,
      id: typeof obj.id === "string" ? obj.id : null,
      title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim().slice(0, 80) : "Widget",
      w,
      ...(typeof obj.tab === "string" ? { tab: obj.tab } : {}),
      raw: item,
      error: issuesText(parsed.error, `widgets.${i}`),
    };
  });
}

/** Saved filters that no longer parse are dropped for the defaults: they only narrow what is shown. */
export function parseFilters(raw: unknown): DashboardFilters {
  const parsed = dashboardFiltersSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : {};
}

export function isVisibilityWord(value: unknown): value is Visibility {
  return typeof value === "string" && (VISIBILITY_ORDER as readonly string[]).includes(value);
}

/** The next widget id: `wdg_` and the next number not yet used. Ids are never reused within a dashboard. */
export function nextWidgetId(taken: Iterable<string | null>): string {
  return nextNumbered("wdg", taken);
}

/** The next tab id, the same way. */
export function nextTabId(taken: Iterable<string | null>): string {
  return nextNumbered("tab", taken);
}

function nextNumbered(prefix: string, taken: Iterable<string | null>): string {
  let max = 0;
  const pattern = new RegExp(`^${prefix}_(\\d+)$`);
  for (const used of taken) {
    const n = used ? Number(pattern.exec(used)?.[1] ?? 0) : 0;
    if (n > max) max = n;
  }
  return `${prefix}_${max + 1}`;
}

/** The filter bar's URL parameters: `range`, not the built-in page's `?period=`, so a link never means two things. */
export const FILTER_PARAMS = ["range", "from", "to", "owner", "leadSource", "country", "campaign", "industry", "compare", "pipeline", "currency"] as const;

/** The filters a URL may repeat, one value each: several reps, several lead sources, several countries. */
export const MANY_PARAMS = new Set<string>(["owner", "leadSource", "country"]);

/**
 * The filters a URL asks for, each checked on its own: one that does not
 * parse is simply not there, and the dashboard's saved value applies. They
 * win over the saved ones (`{...saved, ...fromUrl}`). `compare=0` turns a
 * saved comparison off, `owner=anyone` a saved owner, and `*` a saved lead
 * source, country, pipeline or currency. Countries repeat like reps: country=GB&country=FR.
 */
export function filtersFromSearch(params: Record<string, string | string[] | undefined>): DashboardFilters {
  const one = (key: string) => {
    const raw = params[key];
    const value = (Array.isArray(raw) ? raw[raw.length - 1] : raw)?.trim();
    return value ? value : undefined;
  };
  // A repeated rep, lead source or country is several; "*" or "anyone" among them is all of them.
  const many = (key: string) => {
    const values = [params[key] ?? []].flat().map((v) => v.trim()).filter(Boolean);
    if (values.length === 0) return undefined;
    if (values.includes("*")) return "*";
    if (key === "owner" && values.includes("anyone")) return "anyone";
    const unique = [...new Set(values)];
    return unique.length === 1 ? unique[0] : unique;
  };
  const candidate: Record<string, unknown> = {};
  for (const key of FILTER_PARAMS) {
    const value = MANY_PARAMS.has(key) ? many(key) : one(key);
    if (value === undefined) continue;
    candidate[key] = key === "compare" ? value === "1" : key === "country" && value !== "*" ? [value].flat() : value;
  }
  const out: Record<string, unknown> = {};
  // "*" is the bar's "All lead sources" and "The default pipeline/currency":
  // it clears a saved value rather than naming one.
  for (const key of ["leadSource", "country", "campaign", "industry", "pipeline", "currency"] as const) {
    if (candidate[key] !== "*") continue;
    out[key] = undefined;
    delete candidate[key];
  }
  for (const [key, value] of Object.entries(candidate)) {
    const field = dashboardFiltersSchema.innerType().shape[key as keyof DashboardFilters];
    const parsed = field.safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  // A custom range without both days is no range at all.
  if (out.range === "custom" && !(out.from && out.to)) delete out.range;
  if (typeof out.from === "string" && typeof out.to === "string" && out.from > out.to) {
    delete out.from;
    delete out.to;
    if (out.range === "custom") delete out.range;
  }
  return out as DashboardFilters;
}
