import type { BoardEntryT, CoreFile, FieldEntryT, TypeEntryT, ViewEntryT } from "@/lib/config/sections/core";
import type { Fixtures, SampleRecord } from "@/templates/sample";
import { parseTemplateFile } from "./package";
import { shortDate as formatShortDate } from "@codefox/shared/format/index.ts";

/**
 * A schematic of the main board from its own package and samples, built on the server so the browser gets
 * a few kilobytes per template, not whole packages.
 */

export type PreviewCell =
  | { kind: "label"; text: string; colour: string }
  | { kind: "person"; initials: string; name: string }
  | { kind: "people"; initials: string[] }
  | { kind: "text"; text: string }
  | { kind: "number"; text: string }
  | { kind: "date"; text: string }
  | { kind: "check"; on: boolean }
  | { kind: "rating"; value: number; max: number }
  | { kind: "empty" };

export interface PreviewColumn { key: string; name: string; type: string }
export interface PreviewRow { title: string; cells: PreviewCell[] }
export interface PreviewGroup { label: string; colour: string; count: number; rows: PreviewRow[] }
export interface PreviewView { key: string; name: string; kind: string }

export interface TemplatePreview {
  board: { name: string; record: string; description: string };
  boards: Array<{ key: string; name: string; record: string; views: PreviewView[] }>;
  table: { columns: PreviewColumn[]; groups: PreviewGroup[] };
  kanban: { columns: Array<{ label: string; colour: string; count: number; cards: Array<{ title: string; cells: PreviewCell[] }> }> } | null;
  calendar: { events: Array<{ day: number; title: string; colour: string }> } | null;
  timeline: { bars: Array<{ title: string; start: number; end: number; colour: string }> } | null;
  chart: { name: string; bars: Array<{ label: string; colour: string; value: number }> } | null;
  form: { heading: string; intro: string; fields: string[]; submit: string } | null;
  /** By name. */
  fields: string[];
  automations: string[];
  dashboards: Array<{ name: string; widgets: number }>;
  samples: number;
}

const MAX_COLS = 6;
const ROWS_PER_GROUP = 4;
const DONE = new Set(["done", "cancelled"]);

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).slice(0, 2).join("");
const shortDate = (offset: number) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return formatShortDate(d, { timeZone: "UTC" });
};
const offsetOf = (v: unknown): number | null => {
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.$date === "number") return o.$date;
    if (Array.isArray(o.$at)) return Number(o.$at[0]);
    if (Array.isArray(o.$range)) return Number(o.$range[0]);
  }
  return null;
};
const rangeOf = (v: unknown): [number, number] | null => {
  const o = v && typeof v === "object" ? v as Record<string, unknown> : null;
  return o && Array.isArray(o.$range) ? [Number(o.$range[0]), Number(o.$range[1])] : null;
};

function choiceColour(f: FieldEntryT, label: string): string {
  return f.options?.choices?.find((c) => c.label === label)?.colour ?? "grey";
}

/** Read from the samples themselves. */
type Titles = (f: FieldEntryT, r: SampleRecord) => string | null;

function cellOf(f: FieldEntryT | undefined, v: unknown, people: Fixtures["people"], lookup?: () => string | null): PreviewCell {
  if (f?.type === "lookup") { const t = lookup?.(); return t ? { kind: "text", text: t } : { kind: "empty" }; }
  if (!f || v === null || v === undefined || v === "") return { kind: "empty" };
  switch (f.type) {
    case "status": {
      const s = f.stages?.find((x) => x.key === v);
      return s ? { kind: "label", text: s.label, colour: s.colour ?? "grey" } : { kind: "empty" };
    }
    case "select": return { kind: "label", text: String(v), colour: choiceColour(f, String(v)) };
    case "multi_select": case "tags": {
      const list = Array.isArray(v) ? v.map(String) : [String(v)];
      return list.length ? { kind: "label", text: list.join(", "), colour: choiceColour(f, list[0]!) } : { kind: "empty" };
    }
    case "person": {
      const name = people[String((v as { $who?: string }).$who)]?.name ?? "";
      return name ? { kind: "person", initials: initials(name), name } : { kind: "empty" };
    }
    case "people": {
      const list = (Array.isArray(v) ? v : []).map((x) => people[String((x as { $who?: string } | null)?.$who)]?.name).filter(Boolean) as string[];
      return list.length ? { kind: "people", initials: list.map(initials) } : { kind: "empty" };
    }
    case "date": case "datetime": {
      const d = offsetOf(v);
      return d === null ? { kind: "empty" } : { kind: "date", text: shortDate(d) };
    }
    case "date_range": {
      const r = rangeOf(v);
      return r ? { kind: "date", text: `${shortDate(r[0])} to ${shortDate(r[1])}` } : { kind: "empty" };
    }
    case "currency": return { kind: "number", text: `£${(Number(v) / 100).toLocaleString("en-GB", { maximumFractionDigits: 0 })}` };
    case "percent": return { kind: "number", text: `${Number(v)}%` };
    case "number": return { kind: "number", text: Number(v).toLocaleString("en-GB") };
    case "rating": return { kind: "rating", value: Number(v), max: Number((f.options as { max?: number } | undefined)?.max ?? 5) };
    case "checkbox": return { kind: "check", on: v === true };
    case "link": case "file": case "formula": case "rollup": return { kind: "empty" };
    default: return { kind: "text", text: String(v) };
  }
}

/** In the order of its group field's stages or choices. */
function groupsOf(type: TypeEntryT, view: ViewEntryT | undefined, records: SampleRecord[]): Array<{ label: string; colour: string; match: (r: SampleRecord) => boolean }> {
  const key = (view?.definition.groupBy as { field?: string } | null)?.field;
  const f = key ? type.fields?.find((x) => x.key === key) : undefined;
  if (f?.type === "status") return (f.stages ?? []).map((s) => ({ label: s.label, colour: s.colour ?? "grey", match: (r) => r.values?.[f.key] === s.key }));
  if (f?.type === "select") return (f.options?.choices ?? []).map((c) => ({ label: c.label, colour: c.colour ?? "grey", match: (r) => r.values?.[f.key] === c.label }));
  return [{ label: records.length ? "Main" : "New group", colour: "indigo", match: () => true }];
}

/**
 * Anything it can't judge from the samples alone (a binding like "me", a computed field) lets the record
 * through.
 */
function passes(c: unknown, r: SampleRecord): boolean {
  if (!c || typeof c !== "object") return true;
  const o = c as { all?: unknown[]; any?: unknown[]; not?: unknown; op?: string; left?: { field?: string }; right?: unknown };
  if (Array.isArray(o.all)) return o.all.every((x) => passes(x, r));
  if (Array.isArray(o.any)) return o.any.length === 0 || o.any.some((x) => passes(x, r));
  if (o.not) return !passes(o.not, r);
  const key = o.left?.field;
  if (!key || !o.op || (o.right && typeof o.right === "object" && !Array.isArray(o.right))) return true;
  if (!r.values || !(key in r.values)) return o.op === "neq" || o.op === "not_in" || o.op === "is_empty" ? true : o.op === "eq" || o.op === "in" ? false : true;
  const v = r.values[key];
  switch (o.op) {
    case "eq": return v === o.right;
    case "neq": return v !== o.right;
    case "in": return Array.isArray(o.right) && o.right.includes(v);
    case "not_in": return Array.isArray(o.right) && !o.right.includes(v);
    case "is_empty": return v === null || v === "" || (Array.isArray(v) && !v.length);
    case "is_not_empty": return !(v === null || v === "" || (Array.isArray(v) && !v.length));
    default: return true;
  }
}

export function templatePreview(rawFile: unknown, fixtures: Fixtures | null): TemplatePreview {
  const { file } = parseTemplateFile(rawFile) as { file: CoreFile };
  const types = new Map((file.types ?? []).map((t) => [t.key, t]));
  const boards = file.boards ?? [];
  const main: BoardEntryT | undefined = boards[0];
  const type = main ? types.get(main.objectType) : undefined;
  const people = fixtures?.people ?? {};
  const records = (fixtures?.records ?? []).filter((r) => r.board === main?.key);
  const views = main?.views ?? [];
  const field = (k: string) => type?.fields?.find((f) => f.key === k);
  const statusField = type?.fields?.find((f) => f.type === "status");
  const byRef = new Map((fixtures?.records ?? []).map((r) => [r.ref, r]));
  const titles: Titles = (f, r) => {
    if (f.options?.sourceField !== "title") return null;
    const link = r.values?.[String(f.options.via)];
    const ref = Array.isArray(link) ? (link[0] as { $ref?: string } | undefined)?.$ref : undefined;
    return ref ? byRef.get(ref)?.title ?? null : null;
  };
  const cell = (k: string, r: SampleRecord) => { const f = field(k); return cellOf(f, r.values?.[k], people, f ? () => titles(f, r) : undefined); };
  const readable = (k: string) => { const f = field(k); return !!f && (f.type === "lookup" ? f.options?.sourceField === "title" : !["link", "dependency", "rollup", "formula", "file", "long_text", "time_tracking", "button", "signature", "location", "ai"].includes(f.type)); };

  // Title first, computed and link columns left out.
  const tv = views.find((v) => v.kind === "table");
  const columns: PreviewColumn[] = (tv?.definition.columns ?? type?.fields?.map((f) => f.key) ?? [])
    .filter((k) => k !== "title" && k !== "number" && readable(k))
    .slice(0, MAX_COLS).map((k) => ({ key: k, name: field(k)!.name, type: field(k)!.type }));
  const rowOf = (r: SampleRecord): PreviewRow => ({ title: r.title, cells: columns.map((c) => cell(c.key, r)) });
  const shown = records.filter((r) => passes(tv?.definition.filter, r));
  const groups: PreviewGroup[] = type ? groupsOf(type, tv, shown).map((g) => {
    const hits = shown.filter(g.match);
    return { label: g.label, colour: g.colour, count: hits.length, rows: hits.slice(0, ROWS_PER_GROUP).map(rowOf) };
  }) : [];

  const kv = views.find((v) => v.kind === "kanban");
  const kField = kv ? field(kv.definition.kanban?.statusField ?? "") : statusField;
  const kanban = kField?.stages ? {
    columns: kField.stages.filter((s) => !DONE.has(s.category) || records.some((r) => r.values?.[kField.key] === s.key)).slice(0, 6).map((s) => {
      const hits = records.filter((r) => r.values?.[kField.key] === s.key);
      const meta = (kv?.definition.columns ?? []).filter((k) => k !== "title" && readable(k)).slice(0, 3);
      return { label: s.label, colour: s.colour ?? "grey", count: hits.length, cards: hits.slice(0, 3).map((r) => ({ title: r.title, cells: meta.map((k) => cell(k, r)).filter((c) => c.kind !== "empty") })) };
    }),
  } : null;

  const colourOf = (r: SampleRecord) => {
    const s = statusField?.stages?.find((x) => x.key === r.values?.[statusField.key]);
    return s?.colour ?? "indigo";
  };
  const cv = views.find((v) => v.kind === "calendar");
  const calendar = cv?.definition.calendar ? {
    events: records.flatMap((r) => { const d = offsetOf(r.values?.[cv.definition.calendar!.startField]); return d === null ? [] : [{ day: d, title: r.title, colour: colourOf(r) }]; }),
  } : null;
  const tl = views.find((v) => v.kind === "timeline");
  const timeline = tl?.definition.timeline ? {
    bars: records.flatMap((r) => {
      const t = tl.definition.timeline!;
      const range = rangeOf(r.values?.[t.startField]);
      const a = range?.[0] ?? offsetOf(r.values?.[t.startField]);
      const b = range?.[1] ?? (t.endField ? offsetOf(r.values?.[t.endField]) : null) ?? a;
      return a === null || b === null ? [] : [{ title: r.title, start: a, end: Math.max(a, b), colour: colourOf(r) }];
    }).slice(0, 12),
  } : null;
  const ch = views.find((v) => v.kind === "chart");
  const chart = ch && ch.definition.groupBy ? (() => {
    const gf = field((ch.definition.groupBy as { field: string }).field);
    const m = ch.definition.chart?.measure;
    const sumField = m && m.agg !== "count" ? m.field : undefined;
    const buckets = gf?.type === "status" ? (gf.stages ?? []).map((s) => ({ label: s.label, colour: s.colour ?? "grey", key: s.key as unknown }))
      : (gf?.options?.choices ?? []).map((c) => ({ label: c.label, colour: c.colour ?? "grey", key: c.label as unknown }));
    return {
      name: ch.name,
      bars: buckets.map((bk) => ({
        label: bk.label, colour: bk.colour,
        value: records.filter((r) => r.values?.[gf!.key] === bk.key).reduce((n, r) => n + (sumField ? Number(r.values?.[sumField] ?? 0) : 1), 0),
      })),
    };
  })() : null;
  const fv = views.find((v) => v.kind === "form");
  const fd = fv?.definition.form;
  const form = fd ? {
    heading: fd.heading ?? fv!.name, intro: fd.intro ?? "", submit: fd.submitLabel ?? "Send",
    fields: [fd.titleLabel ?? "Title", ...(fd.fields ?? []).map((k) => field(k)?.name ?? k)],
  } : null;

  return {
    board: { name: main?.name ?? "", record: type?.name ?? "", description: main?.description ?? "" },
    boards: boards.map((b) => ({ key: b.key, name: b.name, record: types.get(b.objectType)?.name ?? "", views: (b.views ?? []).map((v) => ({ key: v.key, name: v.name, kind: v.kind })) })),
    table: { columns, groups }, kanban, calendar, timeline, chart, form, fields: (type?.fields ?? []).map((f) => f.name),
    automations: (file.automations ?? []).map((a) => a.name),
    dashboards: (file.dashboards ?? []).map((d) => ({ name: d.name, widgets: d.widgets.length })),
    samples: fixtures?.records.length ?? 0,
  };
}
