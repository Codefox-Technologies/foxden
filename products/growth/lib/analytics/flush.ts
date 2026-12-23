import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import type { DropReason } from "@/lib/db/schema/revenue";
import type { PageEvent } from "@/lib/revenue/collect";
import type { ActionEvent, EngagementEvent } from "./collect";
import type { DeviceWords } from "./device";
import type { VisitSource } from "./visits-estimate";

/**
 * Each table is one statement, its cap read against what the day already holds inside it. Nothing about a visitor is
 * in any table but `tracked_events`, which only a remembered browser's actions reach.
 */

export const ANALYTICS_CAPS = { names: 300, props: 500, eventPages: 2_000, eventSources: 200, landings: 2_000, engagementPaths: 1_000, flows: 2_000 } as const;

type Value = string | number;
type Row = Record<string, Value>;

class Sums {
  readonly rows = new Map<string, Row>();
  add(key: Record<string, string>, counts: Record<string, number>): void {
    const k = Object.values(key).join("\u0000");
    let r = this.rows.get(k);
    if (!r) this.rows.set(k, (r = { ...key, ...Object.fromEntries(Object.keys(counts).map((c) => [c, 0])) }));
    for (const [c, n] of Object.entries(counts)) r[c] = (r[c] as number) + n;
  }
}

export interface TrackedRow {
  site_id: string;
  visitor_id: string;
  at: string;
  name: string;
  kind: string;
  path: string;
  props: Record<string, string>;
  value_minor: number | null;
  currency: string;
  origin: string;
}

export class AnalyticsBatch {
  readonly landings = new Sums();
  readonly devices = new Sums();
  readonly events = new Sums();
  readonly eventPages = new Sums();
  readonly eventSources = new Sums();
  readonly props = new Sums();
  readonly engaged = new Sums();
  readonly flows = new Sums();
  readonly tracked: TrackedRow[] = [];
  readonly propsDropped = new Map<string, number>();
  private readonly sameMoment = new Map<string, number>();

  page(site: string, day: string, e: PageEvent, device: DeviceWords | null): void {
    if (e.arrival) {
      this.landings.add({ site_id: site, day, path: e.path, source: e.tags.source, medium: e.tags.medium, campaign: e.tags.campaign, referrer_host: e.referrer }, { arrivals: 1 });
    }
    if (device) this.devices.add({ site_id: site, day, ...device }, { views: 1, arrivals: e.arrival ? 1 : 0 });
  }

  action(site: string, day: string, at: number, e: ActionEvent, src: VisitSource | null, remembered: boolean): void {
    const value = e.valueMinor ?? 0;
    this.events.add({ site_id: site, day, name: e.name, kind: e.kind, currency: e.currency }, { events: 1, value_minor: value });
    this.eventPages.add({ site_id: site, day, name: e.name, path: e.path }, { events: 1 });
    if (src) this.eventSources.add({ site_id: site, day, name: e.name, source: src.source, medium: src.medium, campaign: src.campaign, referrer_host: src.referrer }, { events: 1 });
    for (const [key, v] of Object.entries(e.props)) this.props.add({ site_id: site, day, name: e.name, key, value: v, currency: e.currency }, { events: 1, value_minor: value });
    if (e.propsDropped) this.propsDropped.set(`${site}|${day}`, (this.propsDropped.get(`${site}|${day}`) ?? 0) + e.propsDropped);
    if (remembered && e.visitor) {
      // One row a beacon: a batch written twice (the database refused it once) is the same rows.
      const moment = `${site}:${e.visitor}:${at}`;
      const n = this.sameMoment.get(moment) ?? 0;
      this.sameMoment.set(moment, n + 1);
      this.tracked.push({
        site_id: site,
        visitor_id: e.visitor,
        at: new Date(at).toISOString(),
        name: e.name,
        kind: e.kind,
        path: e.path,
        props: e.props,
        value_minor: e.valueMinor,
        currency: e.currency,
        origin: `site:${moment}:${n}`,
      });
    }
  }

  /**
   * The furthest tenth counts as a quarter at 3, a half at 5, three quarters at 8 and the end at 10, so a share is
   * never more than the page was read.
   */
  engagement(site: string, day: string, e: EngagementEvent): void {
    this.engaged.add(
      { site_id: site, day, path: e.path },
      { reports: 1, engaged_ms: e.ms, scroll_25: e.scroll >= 3 ? 1 : 0, scroll_50: e.scroll >= 5 ? 1 : 0, scroll_75: e.scroll >= 8 ? 1 : 0, scroll_100: e.scroll >= 10 ? 1 : 0 },
    );
    if (e.from && e.from !== e.path) this.flows.add({ site_id: site, day, from_path: e.from, to_path: e.path }, { n: 1 });
  }
}

interface Spec {
  table: string;
  keys: Array<[string, string]>;
  attrs?: Array<[string, string]>;
  counts: Array<[string, string]>;
  cap?: { within: string[]; distinct: string[]; max: number; other: Record<string, string>; drop?: DropReason };
  /** `other` past the day's 300th, as `site_event_days` already says. */
  namesFromEvents?: boolean;
}

const SPECS = {
  landings: {
    table: "site_landing_days",
    keys: [["path", "text"], ["source", "text"], ["medium", "text"], ["campaign", "text"], ["referrer_host", "text"]],
    counts: [["arrivals", "int"]],
    cap: { within: [], distinct: ["path", "source", "medium", "campaign", "referrer_host"], max: ANALYTICS_CAPS.landings, other: { path: "other", source: "", medium: "", campaign: "", referrer_host: "" } },
  },
  devices: {
    table: "site_device_days",
    keys: [["device", "text"], ["browser", "text"], ["os", "text"]],
    counts: [["views", "int"], ["arrivals", "int"]],
  },
  events: {
    table: "site_event_days",
    keys: [["name", "text"], ["currency", "text"]],
    attrs: [["kind", "text"]],
    counts: [["events", "int"], ["value_minor", "bigint"]],
    cap: { within: [], distinct: ["name"], max: ANALYTICS_CAPS.names, other: { name: "other", kind: "custom" }, drop: "names" },
  },
  eventPages: {
    table: "site_event_page_days",
    keys: [["name", "text"], ["path", "text"]],
    counts: [["events", "int"]],
    cap: { within: ["name"], distinct: ["path"], max: ANALYTICS_CAPS.eventPages, other: { path: "other" } },
    namesFromEvents: true,
  },
  eventSources: {
    table: "site_event_source_days",
    keys: [["name", "text"], ["source", "text"], ["medium", "text"], ["campaign", "text"], ["referrer_host", "text"]],
    counts: [["events", "int"]],
    cap: { within: ["name"], distinct: ["source", "medium", "campaign", "referrer_host"], max: ANALYTICS_CAPS.eventSources, other: { source: "other", medium: "", campaign: "", referrer_host: "" } },
    namesFromEvents: true,
  },
  props: {
    table: "site_event_prop_days",
    keys: [["name", "text"], ["key", "text"], ["value", "text"], ["currency", "text"]],
    counts: [["events", "int"], ["value_minor", "bigint"]],
    cap: { within: [], distinct: ["name", "key", "value"], max: ANALYTICS_CAPS.props, other: { key: "other", value: "other" }, drop: "props" },
    namesFromEvents: true,
  },
  engagement: {
    table: "site_engagement_days",
    keys: [["path", "text"]],
    counts: [["reports", "int"], ["engaged_ms", "bigint"], ["scroll_25", "int"], ["scroll_50", "int"], ["scroll_75", "int"], ["scroll_100", "int"]],
    cap: { within: [], distinct: ["path"], max: ANALYTICS_CAPS.engagementPaths, other: { path: "other" } },
  },
  flows: {
    table: "site_flow_days",
    keys: [["from_path", "text"], ["to_path", "text"]],
    counts: [["n", "int"]],
    cap: { within: [], distinct: ["from_path", "to_path"], max: ANALYTICS_CAPS.flows, other: { from_path: "other", to_path: "other" } },
  },
} satisfies Record<string, Spec>;

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Every identifier and every `other` is this file's own constant, never input; the rows are one JSON parameter. A new
 * key past the cap is written as the table's other, and counted as dropped in the same statement.
 */
function statement(spec: Spec, rows: Row[]) {
  const T = spec.table;
  const dims = spec.keys.map(([c]) => c);
  const attrs = (spec.attrs ?? []).map(([c]) => c);
  const counts = spec.counts.map(([c]) => c);
  const all = ["site_id", "day", ...dims, ...attrs, ...counts];
  const defs = [["site_id", "text"], ["day", "date"], ...spec.keys, ...(spec.attrs ?? []), ...spec.counts].map(([c, t]) => `${c} ${t}`).join(", ");
  const named = spec.namesFromEvents
    ? `named AS (SELECT ${all.map((c) => (c === "name" ? "CASE WHEN EXISTS (SELECT 1 FROM site_event_days e WHERE e.site_id = i.site_id AND e.day = i.day AND e.name = i.name) THEN i.name ELSE 'other' END AS name" : `i.${c}`)).join(", ")} FROM input i)`
    : `named AS (SELECT * FROM input)`;
  let capped: string;
  if (spec.cap) {
    const { within: w, distinct, max, other } = spec.cap;
    const within = ["site_id", "day", ...w];
    const capCols = [...within, ...distinct];
    const otherCols = distinct.filter((c) => c in other);
    capped = `
      marked AS (SELECT n.*, EXISTS (SELECT 1 FROM ${T} x WHERE ${capCols.map((c) => `x.${c} = n.${c}`).join(" AND ")}) AS known FROM named n),
      held AS (
        SELECT ${within.map((c) => `x.${c}`).join(", ")}, count(DISTINCT (${distinct.map((c) => `x.${c}`).join(", ")}))::int AS held FROM ${T} x
        WHERE (x.site_id, x.day) IN (SELECT DISTINCT site_id, day FROM input) AND NOT (${otherCols.map((c) => `x.${c} = ${lit(other[c]!)}`).join(" AND ")})
        GROUP BY ${within.map((_, i) => i + 1).join(", ")}
      ),
      fresh AS (
        SELECT ${capCols.join(", ")}, row_number() OVER (PARTITION BY ${within.join(", ")} ORDER BY sum(${counts[0]}) DESC, ${distinct.join(", ")}) AS rn
        FROM marked WHERE NOT known GROUP BY ${capCols.join(", ")}
      ),
      capped AS (
        SELECT m.*, (m.known OR coalesce(h.held, 0) + f.rn <= ${max}) AS kept
        FROM marked m LEFT JOIN fresh f USING (${capCols.join(", ")}) LEFT JOIN held h USING (${within.join(", ")})
      )`;
  } else capped = `capped AS (SELECT n.*, true AS kept FROM named n)`;
  const other = spec.cap?.other ?? {};
  const out = (c: string) => (c in other ? `CASE WHEN kept THEN ${c} ELSE ${lit(other[c]!)} END` : c);
  const dropped = spec.cap?.drop
    ? `, dropped AS (
        INSERT INTO site_drop_days (site_id, day, reason, dropped)
        SELECT site_id, day, ${lit(spec.cap.drop)}, sum(${counts[0]})::int FROM capped WHERE NOT kept GROUP BY 1, 2
        ON CONFLICT (site_id, day, reason) DO UPDATE SET dropped = site_drop_days.dropped + EXCLUDED.dropped
        RETURNING 1
      )`
    : "";
  const tail = `,
    ${named},
    ${capped},
    grouped AS (
      SELECT ${["site_id", "day", ...dims].map((c) => `${out(c)} AS ${c}`).join(", ")}${attrs.length ? `, ${attrs.map((c) => `min(${out(c)}) AS ${c}`).join(", ")}` : ""},
             ${spec.counts.map(([c, t]) => `sum(${c})::${t} AS ${c}`).join(", ")}
      FROM capped GROUP BY ${["site_id", "day", ...dims].map((_, i) => i + 1).join(", ")}
    ),
    ins AS (
      INSERT INTO ${T} (${all.join(", ")}) SELECT ${all.join(", ")} FROM grouped
      ON CONFLICT (site_id, day, ${dims.join(", ")}) DO UPDATE SET ${counts.map((c) => `${c} = ${T}.${c} + EXCLUDED.${c}`).join(", ")}
      RETURNING 1
    )${dropped}
    SELECT (SELECT count(*) FROM ins)::int AS written`;
  return sql`WITH input AS (SELECT * FROM json_to_recordset(${JSON.stringify(rows)}::json) AS t(${sql.raw(defs)}))${sql.raw(tail)}`;
}

/** Actions' days first, so the other tables read which names they kept. */
export async function writeAnalytics(tx: Tx, b: AnalyticsBatch): Promise<void> {
  const order: Array<[keyof typeof SPECS, Sums]> = [
    ["events", b.events],
    ["eventPages", b.eventPages],
    ["eventSources", b.eventSources],
    ["props", b.props],
    ["landings", b.landings],
    ["devices", b.devices],
    ["engagement", b.engaged],
    ["flows", b.flows],
  ];
  for (const [name, sums] of order) if (sums.rows.size) await tx.execute(statement(SPECS[name], [...sums.rows.values()]));
  if (b.tracked.length) {
    // A browser that was never remembered has no row to hang it on and is left out.
    await tx.execute(sql`
      INSERT INTO tracked_events (site_id, visitor_id, visit_id, contact_id, at, name, kind, path, props, value_minor, currency, origin)
      SELECT i.site_id, i.visitor_id,
             (SELECT v.id FROM site_visits v WHERE v.visitor_id = i.visitor_id AND v.site_id = i.site_id AND v.started_at <= i.at
                AND v.last_at >= i.at - interval '30 minutes' ORDER BY v.started_at DESC LIMIT 1),
             sv.contact_id, i.at, i.name, i.kind, i.path, i.props, i.value_minor, i.currency, i.origin
      FROM json_to_recordset(${JSON.stringify(b.tracked)}::json)
        AS i(site_id text, visitor_id text, at timestamptz, name text, kind text, path text, props jsonb, value_minor bigint, currency text, origin text)
      JOIN site_visitors sv ON sv.id = i.visitor_id
      ON CONFLICT (origin) DO NOTHING`);
  }
}
