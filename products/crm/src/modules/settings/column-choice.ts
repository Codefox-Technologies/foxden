import { columnsOf, columnLabel, hideable, type ListName } from "./columns";

/**
 * Client-safe. A person's own columns on a list, on top of the team's, whose word still wins: a column an
 * admin hid stays away whatever this says, and a custom field shows by default only when an admin put it
 * on the list (`inList`).
 */

/** So a custom field's key never meets a built-in column's. */
export const CUSTOM_PREFIX = "cf.";

export const columnsCookie = (list: string) => `crm_columns_${list}`;

/**
 * `order` names every column the person had when they last chose; `off` the ones they switched off;
 * `widths` are in pixels.
 */
export interface ColumnChoice {
  order: string[];
  off: string[];
  widths?: Record<string, number>;
}

/** In pixels. */
export const MIN_WIDTH = 64;
export const MAX_WIDTH = 800;
export const clampWidth = (px: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, px)));

const KEY = /^[A-Za-z0-9_.]{1,80}$/;
const keys = (text: string | undefined) => [...new Set((text ?? "").split(",").filter((k) => KEY.test(k)))];

/** "key:px,key:px"; a pair that does not read is dropped. */
function widthsOf(text: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const pair of (text ?? "").split(",")) {
    const [key = "", px = ""] = pair.split(":");
    if (KEY.test(key) && /^\d{1,4}$/.test(px)) out[key] = clampWidth(Number(px));
  }
  return out;
}

/** "<order>|<off>|<widths>" as comma lists. Anything unreadable is no choice at all. */
function parseColumnChoice(raw: string | undefined | null): ColumnChoice {
  const [order, off, widths] = (raw ? safeDecode(raw) : "").split("|");
  const w = widthsOf(widths);
  return { order: keys(order), off: keys(off), ...(Object.keys(w).length ? { widths: w } : {}) };
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

export function serializeColumnChoice(choice: ColumnChoice): string {
  const widths = Object.entries(choice.widths ?? {}).map(([key, px]) => `${key}:${px}`);
  return `${choice.order.join(",")}|${choice.off.join(",")}${widths.length ? `|${widths.join(",")}` : ""}`;
}

export interface ListColumn {
  key: string;
  label: string;
  /** Its key starts `cf.`. */
  custom?: boolean;
  /** Hidden for everyone by an admin: listed, greyed, never shown. */
  everyone?: boolean;
  /** A built-in column, or a custom field on the list. */
  byDefault: boolean;
  sort?: string;
  /** The column that links to the record: never moves or hides. */
  fixed?: boolean;
}

export type ArrangedColumn = ListColumn & { shown: boolean; width?: number };

/**
 * A column added since the person chose keeps its default and goes last; one that no longer exists drops
 * out of `order`.
 */
function arrangeColumns(columns: readonly ListColumn[], choice: ColumnChoice): ArrangedColumn[] {
  const known = new Set(choice.order);
  const rank = (c: ListColumn, i: number) => (c.fixed ? -1 : known.has(c.key) ? choice.order.indexOf(c.key) : choice.order.length + i);
  return columns
    .map((c, i) => ({ c, r: rank(c, i) }))
    .sort((a, b) => a.r - b.r)
    .map(({ c }) => ({
      ...c,
      shown: c.fixed || (!c.everyone && !choice.off.includes(c.key) && (known.has(c.key) || c.byDefault)),
      ...(choice.widths?.[c.key] ? { width: choice.widths[c.key] } : {}),
    }));
}

/** Every column in order, the hidden ones off, the dragged widths kept. */
export function choiceOf(arranged: readonly ArrangedColumn[]): ColumnChoice {
  const movable = arranged.filter((c) => !c.fixed);
  const widths = Object.fromEntries(arranged.flatMap((c) => (c.width ? [[c.key, c.width]] : [])));
  return {
    order: movable.map((c) => c.key),
    off: movable.filter((c) => !c.shown && !c.everyone).map((c) => c.key),
    ...(Object.keys(widths).length ? { widths } : {}),
  };
}

/**
 * Before the heading holding `target`, or `after` it. A heading can hold two columns (Company and Region
 * on Leads), and both move together. The name column and a drop on itself change nothing.
 */
export function dropColumn(arranged: readonly ArrangedColumn[], keys: readonly string[], target: readonly string[], after: boolean): ColumnChoice {
  const moving = new Set(keys.filter((k) => arranged.some((c) => c.key === k && !c.fixed)));
  if (!moving.size || target.some((k) => moving.has(k))) return choiceOf(arranged);
  const rest = arranged.filter((c) => !moving.has(c.key));
  const at = target.map((k) => rest.findIndex((c) => c.key === k)).filter((i) => i >= 0);
  if (!at.length) return choiceOf(arranged);
  // Never ahead of the name column.
  const to = Math.max(after ? Math.max(...at) + 1 : Math.min(...at), rest.findLastIndex((c) => c.fixed) + 1);
  rest.splice(to, 0, ...arranged.filter((c) => moving.has(c.key)));
  return choiceOf(rest);
}

/** null goes back to the list's own width. */
export function resizeColumn(arranged: readonly ArrangedColumn[], key: string, px: number | null): ColumnChoice {
  return choiceOf(arranged.map((c) => (c.key === key ? { ...c, width: px === null ? undefined : clampWidth(px) } : c)));
}

export function toggleColumn(arranged: readonly ArrangedColumn[], key: string, shown: boolean): ColumnChoice {
  return choiceOf(arranged.map((c) => (c.key === key && !c.fixed && !c.everyone ? { ...c, shown } : c)));
}

/** Past its next shown neighbour on the left (-1) or right (1). Past an end: unchanged. */
export function nudgeColumn(arranged: readonly ArrangedColumn[], key: string, step: -1 | 1): ColumnChoice {
  const list = [...arranged];
  const from = list.findIndex((c) => c.key === key);
  let to = from + step;
  while (to >= 0 && to < list.length && !list[to]!.shown) to += step;
  if (from < 0 || to < 0 || to >= list.length || list[to]!.fixed || list[from]!.fixed) return choiceOf(list);
  list.splice(to, 0, ...list.splice(from, 1));
  return choiceOf(list);
}

/**
 * Built-in, then the admin's own. `hidden` is the team's (`hiddenColumnsWithFields`); the name column is
 * fixed.
 */
function listColumns(
  list: ListName,
  hidden: readonly string[],
  custom: readonly { key: string; label: string; inList: boolean }[],
  labels: Partial<Record<string, string>> = {},
  sorts: Partial<Record<string, string>> = {},
): ListColumn[] {
  return [
    ...columnsOf(list).map((key) => ({
      key,
      label: labels[key] ?? columnLabel(list, key),
      byDefault: true,
      ...(hideable(key) ? {} : { fixed: true }),
      ...(hidden.includes(`${list}.${key}`) ? { everyone: true } : {}),
      ...(sorts[key] ? { sort: sorts[key] } : {}),
    })),
    ...custom.map((f) => ({ key: `${CUSTOM_PREFIX}${f.key}`, label: f.label, custom: true, byDefault: f.inList })),
  ];
}

/** The hidden set is the team's plus the person's. */
export function columnSetup<F extends { key: string; label: string; inList: boolean }>(
  list: ListName,
  teamHidden: readonly string[],
  custom: readonly F[],
  cookie: string | undefined,
  labels?: Partial<Record<string, string>>,
  sorts?: Partial<Record<string, string>>,
) {
  const columns = arrangeColumns(listColumns(list, teamHidden, custom, labels, sorts), parseColumnChoice(cookie));
  const off = columns.filter((c) => !c.custom && !c.shown).map((c) => `${list}.${c.key}`);
  const shownCustom = columns.filter((c) => c.custom && c.shown).map((c) => c.key.slice(CUSTOM_PREFIX.length));
  return {
    columns,
    hidden: [...new Set([...teamHidden, ...off])],
    listed: shownCustom.map((key) => custom.find((f) => f.key === key)!),
    order: columns.map((c) => c.key),
    widths: Object.fromEntries(columns.flatMap((c) => (c.width ? [[c.key, c.width]] : []))),
  };
}

/**
 * The heading's menu writes the same address param as the Filter menu, so the filter bar, a saved view and
 * the heading show one filter.
 */
export type ColumnFilter = {
  param: string;
  options: readonly { value: string; label: string }[];
  /** A money column's currencies: its heading also takes `<currency>:<whole units>`. */
  atLeast?: readonly string[];
  /** A typed range or words, as the Filter menu's `entry`. */
  entry?: { kind: "text" | "number" | "date"; units?: readonly string[] };
};

/**
 * `byColumn` names the column each facet filters ({ location: "region" }); an admin's own fields
 * (`cf.<key>`) need no entry.
 */
export function columnFilters(
  facets: readonly { name: string; options: readonly (string | { value: string; label: string })[]; atLeast?: readonly string[]; entry?: ColumnFilter["entry"] }[],
  byColumn: Readonly<Record<string, string>> = {},
): Record<string, ColumnFilter> {
  const out: Record<string, ColumnFilter> = {};
  for (const facet of facets) {
    const column = Object.keys(byColumn).find((key) => byColumn[key] === facet.name) ?? (facet.name.startsWith("cf.") ? facet.name : null);
    if (column) {
      out[column] = {
        param: facet.name,
        options: facet.options.map((o) => (typeof o === "string" ? { value: o, label: o } : { value: o.value, label: o.label })),
        ...(facet.atLeast?.length ? { atLeast: facet.atLeast } : {}),
        ...(facet.entry && !facet.entry.units ? { entry: facet.entry } : {}),
      };
    }
  }
  return out;
}
