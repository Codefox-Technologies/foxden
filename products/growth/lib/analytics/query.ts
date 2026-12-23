import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { channelCase, loadChannels, type ChannelSet } from "@/lib/revenue/channels";
import { foldedMonths, splitPeriod } from "./months";
import type { Range } from "./period";

/**
 * Every surface reads here, so no two disagree. With no filter, the day tables and month twins; with one, the visit
 * rows. A site that counts views only has no visit rows: there a filter reaches only the cards one anonymous table
 * holds both sides of, and every other card says so.
 */

export const FACETS = ["page", "entry", "source", "channel", "campaign", "medium", "content", "term", "referrer", "event", "prop", "device", "browser", "os", "country", "region"] as const;
export type Facet = (typeof FACETS)[number];
export const OPS = ["is", "is_not", "contains", "not_contains"] as const;
export type Op = (typeof OPS)[number];
export interface Filter {
  facet: Facet;
  op: Op;
  values: string[];
  key?: string;
}
export const FILTER_LIMITS = { filters: 10, values: 20, value: 300 } as const;

export const FACET_WORDS: Readonly<Record<Facet, string>> = {
  page: "Page",
  entry: "Entry page",
  source: "Source",
  channel: "Channel",
  campaign: "Campaign",
  medium: "Medium",
  content: "Content",
  term: "Term",
  referrer: "Referring site",
  event: "Action",
  prop: "Action property",
  device: "Device",
  browser: "Browser",
  os: "System",
  country: "Country",
  region: "Region",
};

export function readFilters(raw: unknown): Filter[] | { error: string } {
  if (raw === undefined || raw === null || raw === "") return [];
  if (!Array.isArray(raw)) return { error: "Give filters as a list, each with facet, op and values." };
  if (raw.length > FILTER_LIMITS.filters) return { error: `At most ${FILTER_LIMITS.filters} filters.` };
  const out: Filter[] = [];
  for (const f of raw) {
    if (!f || typeof f !== "object") return { error: "Each filter is an object with facet, op and values." };
    const o = f as Record<string, unknown>;
    if (!(FACETS as readonly string[]).includes(String(o.facet))) return { error: `A filter's facet is one of ${FACETS.join(", ")}.` };
    const op = o.op === undefined ? "is" : String(o.op);
    if (!(OPS as readonly string[]).includes(op)) return { error: `A filter's op is one of ${OPS.join(", ")}.` };
    const values = (Array.isArray(o.values) ? o.values : o.value !== undefined ? [o.value] : []).map((v) => String(v).trim()).filter(Boolean);
    if (!values.length || values.length > FILTER_LIMITS.values || values.some((v) => v.length > FILTER_LIMITS.value)) return { error: `A filter has 1 to ${FILTER_LIMITS.values} values of at most ${FILTER_LIMITS.value} characters.` };
    if (o.facet === "prop" && (typeof o.key !== "string" || !/^[a-z0-9_]{1,40}$/.test(o.key))) return { error: "An action property filter names its key, such as aisle." };
    out.push({ facet: o.facet as Facet, op: op as Op, values, ...(o.facet === "prop" ? { key: o.key as string } : {}) });
  }
  return out;
}

/** `facet:op:value|value`, with `key` after the facet for a property. */
export function filtersFromParams(list: readonly string[]): Filter[] {
  const read = readFilters(
    list.map((s) => {
      const [head = "", op = "is", ...rest] = s.split(":");
      const [facet = "", key] = head.split(".");
      return { facet, op, values: rest.join(":").split("|"), ...(key ? { key } : {}) };
    }),
  );
  return "error" in read ? [] : read;
}
export const filterParam = (f: Filter): string => `${f.facet}${f.key ? `.${f.key}` : ""}:${f.op}:${f.values.join("|")}`;

export const CARDS = ["band", "by_day", "sources", "pages", "entry_pages", "exit_pages", "events", "devices", "countries", "engagement", "next_pages", "remembered"] as const;
export type Card = (typeof CARDS)[number];

/** Engagement is per page, so only a page filter reaches it. */
const ON_ROWS: Readonly<Record<Card, (f: Facet) => boolean>> = {
  band: (f) => f !== "prop",
  by_day: (f) => f !== "prop",
  sources: (f) => f !== "prop",
  pages: (f) => f !== "prop",
  entry_pages: (f) => f !== "prop",
  exit_pages: (f) => f !== "prop",
  events: () => true,
  devices: (f) => f !== "prop",
  countries: (f) => f !== "prop",
  engagement: (f) => f === "page",
  next_pages: (f) => f !== "prop",
  remembered: () => true,
};
const SOURCEISH: readonly Facet[] = ["source", "channel", "campaign", "medium", "content", "term", "referrer"];
const PLACEISH: readonly Facet[] = ["device", "browser", "os", "country", "region"];
const ON_COUNTS: Readonly<Record<Card, (f: Facet) => boolean>> = {
  band: (f) => PLACEISH.includes(f) || f === "page",
  by_day: (f) => PLACEISH.includes(f) || f === "page",
  sources: (f) => SOURCEISH.includes(f) || f === "entry",
  pages: (f) => f === "page" || f === "entry" || SOURCEISH.includes(f),
  entry_pages: (f) => f === "entry" || SOURCEISH.includes(f),
  exit_pages: () => false,
  events: (f) => f === "event" || f === "prop" || f === "page",
  devices: (f) => PLACEISH.includes(f),
  countries: (f) => f === "country" || f === "region",
  engagement: (f) => f === "page",
  next_pages: (f) => f === "page",
  remembered: () => true,
};

export function reaches(card: Card, filters: readonly Filter[], rows: boolean): boolean {
  const rule = rows ? ON_ROWS[card] : ON_COUNTS[card];
  return filters.every((f) => rule(f.facet));
}

export function reachWords(card: Card, filters: readonly Filter[], rows: boolean): string | null {
  const rule = rows ? ON_ROWS[card] : ON_COUNTS[card];
  const missed = filters.find((f) => !rule(f.facet));
  if (!missed) return null;
  const facet = FACET_WORDS[missed.facet].toLowerCase();
  if (missed.facet === "prop") return `Not filtered by ${facet}: properties are counted per action, not per visit.`;
  if (card === "engagement") return `Not filtered by ${facet}: time on page and scroll are counted per page, with nothing about the visit.`;
  if (!rows && SOURCEISH.includes(missed.facet)) return `Not filtered by ${facet}: page views after the first page do not carry where the visit came from. See remembered visits below.`;
  if (!rows && missed.facet === "page") return `Not filtered by page: a page view does not carry where the visit came from after its first page.`;
  return `Not filtered by ${facet}: this site counts views only, so these counts are kept apart.`;
}

const J = (v: unknown) => JSON.stringify(v);

export const COUNT_TABLES = {
  page: ["site_page_days", "site_page_months"],
  source: ["site_source_days", "site_source_months"],
  landing: ["site_landing_days", "site_landing_months"],
  device: ["site_device_days", "site_device_months"],
  event: ["site_event_days", "site_event_months"],
  eventPage: ["site_event_page_days", "site_event_page_months"],
  eventSource: ["site_event_source_days", "site_event_source_months"],
  prop: ["site_event_prop_days", "site_event_prop_months"],
  engagement: ["site_engagement_days", "site_engagement_months"],
  flow: ["site_flow_days", "site_flow_months"],
} as const;
export type CountTable = keyof typeof COUNT_TABLES;

export async function readCounts<T extends Record<string, unknown>>(
  dbx: DbOrTx,
  table: CountTable,
  siteIds: readonly string[],
  range: Range,
  by: readonly string[],
  sums: readonly string[],
  where?: SQL,
): Promise<T[]> {
  if (!siteIds.length) return [];
  const [days, months] = COUNT_TABLES[table];
  const byDay = by.includes("day");
  const split = byDay ? { months: [] as string[], days: [[range.from, range.to]] as Array<[string, string]> } : splitPeriod(range.from, range.to, await foldedMonths(dbx, range.from, range.to));
  const cols = (unit: "day" | "month") => sql.raw([...by.map((b) => (b === "day" ? (unit === "day" ? "day::text AS day" : "month::text AS day") : b)), ...sums].join(", "));
  const ids = sql`site_id IN (SELECT value FROM json_array_elements_text(${J(siteIds)}::json))`;
  const extra = where ? sql` AND ${where}` : sql``;
  const parts: SQL[] = [];
  if (split.days.length) {
    const ranges = sql.join(
      split.days.map(([a, b]) => sql`day BETWEEN ${a}::date AND ${b}::date`),
      sql` OR `,
    );
    parts.push(sql`SELECT ${cols("day")} FROM ${sql.raw(days)} WHERE ${ids} AND (${ranges})${extra}`);
  }
  if (split.months.length) parts.push(sql`SELECT ${cols("month")} FROM ${sql.raw(months)} WHERE ${ids} AND month IN (SELECT value::date FROM json_array_elements_text(${J(split.months)}::json))${extra}`);
  const group = by.length ? sql.raw(` GROUP BY ${by.join(", ")}`) : sql``;
  const summed = sql.raw([...by, ...sums.map((s) => `sum(${s})::bigint AS ${s}`)].join(", "));
  const rows = await dbx.execute<T>(sql`SELECT ${summed} FROM (${sql.join(parts, sql` UNION ALL `)}) t${group}`);
  return [...rows].map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, sums.includes(k) ? Number(v) : v])) as T);
}

/** The same expression as the rows' cell index, so the index is read. */
export const CELL = sql.raw(
  `hashtextextended(${["source", "medium", "campaign", "content", "term", "referrer_host", "click_kind", "country", "region", "device", "browser", "os"].map((c) => `r.${c}`).join(" || E'\\x1f' || ")}, 0)`,
);

const lowered = (s: string) => s.toLowerCase();

export function visitCondition(f: Filter, channels: ChannelSet): SQL | null {
  const col: Partial<Record<Facet, string>> = {
    entry: "r.entry",
    source: "r.source",
    campaign: "r.campaign",
    medium: "r.medium",
    content: "r.content",
    term: "r.term",
    referrer: "r.referrer_host",
    device: "r.device",
    browser: "r.browser",
    os: "r.os",
    country: "r.country",
    region: "r.region",
  };
  const values = f.values;
  const positive = f.op === "is" || f.op === "contains";
  let cond: SQL;
  if (f.facet === "prop") return null;
  if (f.facet === "page" || f.facet === "event") {
    const arr = sql.raw(f.facet === "page" ? "r.paths" : "r.actions");
    cond =
      f.op === "is" || f.op === "is_not"
        ? sql`${arr} && ARRAY(SELECT json_array_elements_text(${J(values)}::json))`
        : sql`EXISTS (SELECT 1 FROM unnest(${arr}) AS x(v), json_array_elements_text(${J(values.map(lowered))}::json) AS w(v) WHERE strpos(lower(x.v), w.v) > 0)`;
  } else if (f.facet === "channel") {
    const ch = channelCase(channels, { source: sql.raw("r.source"), medium: sql.raw("r.medium"), campaign: sql.raw("r.campaign"), referrer: sql.raw("r.referrer_host"), click: sql.raw("r.click_kind") });
    const ids = channels.channels.filter((c) => values.some((v) => lowered(v) === lowered(c.name) || v === c.id || (f.op.endsWith("contains") && lowered(c.name).includes(lowered(v))))).map((c) => c.id);
    cond = sql`${ch} IN (SELECT value FROM json_array_elements_text(${J(ids)}::json))`;
  } else {
    const c = sql.raw(col[f.facet]!);
    cond =
      f.op === "is" || f.op === "is_not"
        ? sql`lower(${c}) IN (SELECT value FROM json_array_elements_text(${J(values.map(lowered))}::json))`
        : sql`EXISTS (SELECT 1 FROM json_array_elements_text(${J(values.map(lowered))}::json) AS w(v) WHERE strpos(lower(${c}), w.v) > 0)`;
  }
  return positive ? cond : sql`NOT (${cond})`;
}

export function visitWhere(filters: readonly Filter[], channels: ChannelSet): SQL {
  const parts = filters.map((f) => visitCondition(f, channels)).filter((c): c is SQL => c !== null);
  return parts.length ? sql.join(parts, sql` AND `) : sql`true`;
}

export interface VisitFigures {
  visitors: number;
  visits: number;
  bounces: number;
  seconds: number;
  pages: number;
}

/** An action's property is one no row holds. A filter of only these reads the cells. */
const CELL_FACETS: ReadonlySet<Facet> = new Set<Facet>(["source", "channel", "campaign", "medium", "content", "term", "referrer", "device", "browser", "os", "country", "region", "prop"]);
export const cellsReach = (filters: readonly Filter[]): boolean => filters.every((f) => CELL_FACETS.has(f.facet));

/** A number for one site, text for several: a record is compared field by field, and spilled to disk. */
const visitorKey = (siteIds: readonly string[], a: string, n: string): SQL =>
  sql.raw(siteIds.length === 1 ? `((${a}.day - DATE '2000-01-01')::bigint * 2147483648 + ${n})` : `((${a}.site_id || ':' || ${a}.day || ':' || ${n}) COLLATE "C")`);

const siteDays = (siteIds: readonly string[], range: Range): SQL =>
  sql`r.site_id IN (${sql.join(
    siteIds.map((id) => sql`${id}`),
    sql`, `,
  )}) AND r.day BETWEEN ${range.from}::date AND ${range.to}::date`;

/** With filters the cells hold: the digested rows of the matching cells and the rows not yet digested. */
function rowsOf(siteIds: readonly string[], range: Range, filters: readonly Filter[], where: SQL): SQL {
  const at = siteDays(siteIds, range);
  if (!filters.length || !cellsReach(filters)) return sql`(SELECT r.* FROM site_visit_rows r WHERE ${at} AND ${where}) r`;
  return sql`(
    SELECT r.* FROM site_visit_rows r WHERE r.digested AND ${at} AND ${CELL} = ANY(ARRAY(SELECT DISTINCT r.cell FROM site_visit_cells r WHERE ${at} AND ${where})) AND ${where}
    UNION ALL
    SELECT r.* FROM site_visit_rows r WHERE NOT r.digested AND ${at} AND ${where}) r`;
}

/** The rows not yet digested count as cells of one visit each. */
function cellsOf(siteIds: readonly string[], range: Range, where: SQL, cols: readonly string[], k?: string): SQL {
  const at = siteDays(siteIds, range);
  const keep = sql.raw(cols.map((c) => `r.${c}, `).join("") + (k ? `${k} AS k, ` : ""));
  return sql`m AS (
    SELECT ${keep}r.site_id, r.day, r.visits, r.bounces, r.seconds, r.pages, r.numbers FROM site_visit_cells r WHERE ${at} AND ${where}
    UNION ALL
    SELECT ${keep}r.site_id, r.day, 1, r.bounced::int, r.seconds::bigint, r.pages::bigint, ARRAY[r.day_number] FROM site_visit_rows r WHERE NOT r.digested AND ${at} AND ${where})`;
}

export async function visitBand(dbx: DbOrTx, siteIds: readonly string[], range: Range, filters: readonly Filter[], channels?: ChannelSet): Promise<VisitFigures> {
  if (!siteIds.length) return { visitors: 0, visits: 0, bounces: 0, seconds: 0, pages: 0 };
  const where = visitWhere(filters, channels ?? (await loadChannels(dbx)));
  const [row] = await dbx.execute<{ visitors: number; visits: number; bounces: number; seconds: string; pages: string }>(
    filters.length && cellsReach(filters)
      ? sql`WITH ${cellsOf(siteIds, range, where, [])}
          SELECT (SELECT count(DISTINCT ${visitorKey(siteIds, "m", "u.n")}) FROM m, unnest(m.numbers) AS u(n))::int AS visitors, coalesce(sum(m.visits), 0)::int AS visits,
                 coalesce(sum(m.bounces), 0)::int AS bounces, coalesce(sum(m.seconds), 0)::bigint AS seconds, coalesce(sum(m.pages), 0)::bigint AS pages FROM m`
      : sql`SELECT count(DISTINCT ${visitorKey(siteIds, "r", "r.day_number")})::int AS visitors, count(*)::int AS visits, count(*) FILTER (WHERE r.bounced)::int AS bounces,
                 coalesce(sum(r.seconds), 0)::bigint AS seconds, coalesce(sum(r.pages), 0)::bigint AS pages
          FROM ${rowsOf(siteIds, range, filters, where)}`,
  );
  return { visitors: row?.visitors ?? 0, visits: row?.visits ?? 0, bounces: row?.bounces ?? 0, seconds: Number(row?.seconds ?? 0), pages: Number(row?.pages ?? 0) };
}

export async function visitGroups(
  dbx: DbOrTx,
  siteIds: readonly string[],
  range: Range,
  filters: readonly Filter[],
  by: "day" | "entry" | "exit" | "path" | "action" | "source" | "device" | "browser" | "os" | "country" | "region" | "next",
  channels?: ChannelSet,
  limit = 1000,
): Promise<Array<{ key: string; key2?: string; visitors: number; visits: number; bounces: number; seconds: number; source?: { source: string; medium: string; campaign: string; content: string; term: string; referrer: string; click: string } }>> {
  if (!siteIds.length) return [];
  const where = visitWhere(filters, channels ?? (await loadChannels(dbx)));
  const from = rowsOf(siteIds, range, filters, where);
  const figures = sql`count(DISTINCT ${visitorKey(siteIds, "r", "r.day_number")})::int AS visitors, count(*)::int AS visits, count(*) FILTER (WHERE r.bounced)::int AS bounces, coalesce(sum(r.seconds), 0)::bigint AS seconds`;
  const SOURCE = ["source", "medium", "campaign", "content", "term", "referrer_host", "click_kind"];
  const cellKeys = by === "source" ? SOURCE : by === "day" ? ["day"] : ["device", "browser", "os", "country", "region"].includes(by) ? [by] : null;
  let rows: Array<Record<string, unknown>>;
  if (filters.length && cellsReach(filters) && cellKeys) {
    // Grouped by a number that stands for the key: the key's text sorted beside every visitor spilled to disk.
    const keys = sql.raw(cellKeys.map((k) => `m.${k}`).join(", "));
    const k = by === "day" ? "(r.day - DATE '2000-01-01')::bigint" : `hashtextextended(${cellKeys.map((c) => `r.${c}`).join(" || E'\\x1f' || ")}, 0)`;
    const order = by === "day" ? sql`s.day` : sql`s.visits DESC, ${sql.raw(cellKeys.map((c) => `s.${c}`).join(", "))}`;
    rows = [
      ...(await dbx.execute(sql`
        WITH ${cellsOf(siteIds, range, where, cellKeys.filter((c) => c !== "day"), k)},
          s AS (SELECT ${keys}, m.k, sum(m.visits)::int AS visits, sum(m.bounces)::int AS bounces, sum(m.seconds)::bigint AS seconds FROM m GROUP BY ${keys}, m.k),
          v AS (SELECT m.k, count(DISTINCT ${visitorKey(siteIds, "m", "u.n")})::int AS visitors FROM m, unnest(m.numbers) AS u(n) GROUP BY m.k)
        SELECT s.*, v.visitors${by === "day" ? sql`, s.day::text AS key` : sql``} FROM s JOIN v USING (k) ORDER BY ${order} LIMIT ${limit}`)),
    ].map((r) => (by === "source" || by === "day" ? r : { ...r, key: r[by] }));
  } else if (by === "path" || by === "action") {
    const arr = sql.raw(by === "path" ? "r.paths" : "r.actions");
    rows = [
      ...(await dbx.execute(sql`
        SELECT x.v AS key, ${figures} FROM ${from}, LATERAL (SELECT DISTINCT v FROM unnest(${arr}) AS u(v)) x
        GROUP BY x.v ORDER BY visitors DESC, x.v LIMIT ${limit}`)),
    ];
  } else if (by === "next") {
    rows = [
      ...(await dbx.execute(sql`
        SELECT p.a AS key, p.b AS key2, ${figures} FROM ${from},
          LATERAL (SELECT r.paths[i] AS a, r.paths[i + 1] AS b FROM generate_series(1, cardinality(r.paths) - 1) AS g(i)) p
        GROUP BY p.a, p.b ORDER BY visits DESC, p.a, p.b LIMIT ${limit}`)),
    ];
  } else if (by === "source") {
    rows = [
      ...(await dbx.execute(sql`
        SELECT r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, ${figures} FROM ${from}
        GROUP BY 1, 2, 3, 4, 5, 6, 7 ORDER BY visits DESC LIMIT ${limit}`)),
    ];
  } else {
    const col = sql.raw(by === "day" ? "r.day::text" : `r.${by}`);
    rows = [...(await dbx.execute(sql`SELECT ${col} AS key, ${figures} FROM ${from} GROUP BY 1 ORDER BY ${by === "day" ? sql`1` : sql`visits DESC, 1`} LIMIT ${limit}`))];
  }
  if (by === "source")
    rows = rows.map((r) => ({ ...r, key: "", source: { source: r.source as string, medium: r.medium as string, campaign: r.campaign as string, content: r.content as string, term: r.term as string, referrer: r.referrer_host as string, click: r.click_kind as string } }));
  return rows.map((r) => ({
    key: String(r.key ?? ""),
    ...(r.key2 !== undefined ? { key2: String(r.key2) } : {}),
    visitors: Number(r.visitors),
    visits: Number(r.visits),
    bounces: Number(r.bounces),
    seconds: Number(r.seconds),
    ...(r.source ? { source: r.source as never } : {}),
  }));
}
