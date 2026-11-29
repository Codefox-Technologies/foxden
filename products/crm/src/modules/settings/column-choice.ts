import { columnsOf, columnLabel, hideable, type ListName } from "./columns";

/**
 * Each person's own columns on a list (Corwin: "make the configurability
 * visible where people work", as Twenty's Options → Fields does): which columns
 * they see and in what order, on top of what the team set. The team's word
 * still wins: a column an admin hid (`hidden_columns`, `hidden_fields`) stays
 * away whatever this says, and a custom field shows by default only when an
 * admin put it on the list (`inList`).
 *
 * Kept in a cookie per list, read by the page on the server, as the Overview's
 * period is: a preference of this browser's, with no table and no audit row.
 * ponytail: per browser, not per account; a column on `users` (as the
 * sidebar's 0123) when somebody wants it to follow them to another machine.
 *
 * Pure and client-safe: the Options menu writes the cookie with it.
 */

/** A custom field's key in a choice, so it never meets a built-in column's. */
export const CUSTOM_PREFIX = "cf.";

export const columnsCookie = (list: string) => `crm_columns_${list}`;

/**
 * `order` names every column the person had when they last chose, in their
 * order; `off` the ones they switched off; `widths` the ones they dragged
 * wider or narrower from the header's edge (Corwin), in pixels.
 */
export interface ColumnChoice {
  order: string[];
  off: string[];
  widths?: Record<string, number>;
}

/** The narrowest and widest a dragged column can be, in pixels. */
export const MIN_WIDTH = 64;
export const MAX_WIDTH = 800;
export const clampWidth = (px: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, px)));

const KEY = /^[A-Za-z0-9_.]{1,80}$/;
const keys = (text: string | undefined) => [...new Set((text ?? "").split(",").filter((k) => KEY.test(k)))];

/** "key:px,key:px" as widths; a pair that does not read is dropped. */
function widthsOf(text: string | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const pair of (text ?? "").split(",")) {
    const [key = "", px = ""] = pair.split(":");
    if (KEY.test(key) && /^\d{1,4}$/.test(px)) out[key] = clampWidth(Number(px));
  }
  return out;
}

/** The cookie's value, "<order>|<off>|<widths>" as comma lists. Anything unreadable is no choice at all. */
export function parseColumnChoice(raw: string | undefined | null): ColumnChoice {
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

/** A column as the list's Options menu offers it. */
export interface ListColumn {
  key: string;
  label: string;
  /** An admin's own field (its key starts `cf.`). */
  custom?: boolean;
  /** Hidden for everyone by an admin: listed, greyed, never shown. */
  everyone?: boolean;
  /** Shown when the person has said nothing about it: a built-in column, or a custom field on the list. */
  byDefault: boolean;
  /** The table's sort key, when it sorts by this column. */
  sort?: string;
  /** Never moves or hides: the column that links to the record. */
  fixed?: boolean;
}

export type ArrangedColumn = ListColumn & { shown: boolean; width?: number };

/**
 * The columns in the person's order, each with whether it shows. A column they
 * have never seen (a field added since) keeps its default and goes last, as a
 * new field does in Twenty; one that no longer exists drops out of `order`.
 */
export function arrangeColumns(columns: readonly ListColumn[], choice: ColumnChoice): ArrangedColumn[] {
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

/** The choice that draws `arranged` as it now is: every column in order, the hidden ones off, the dragged widths kept. */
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
 * `arranged` with the heading holding `keys` dropped beside the one holding
 * `target` (Corwin: a heading dragged onto another), before it or
 * `after` it. A heading holds two columns on Leads (Company and Region), and
 * both move together. The name column and a drop on itself change nothing.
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

/** `arranged` with one column's width dragged to `px`, or back to the list's own with null. */
export function resizeColumn(arranged: readonly ArrangedColumn[], key: string, px: number | null): ColumnChoice {
  return choiceOf(arranged.map((c) => (c.key === key ? { ...c, width: px === null ? undefined : clampWidth(px) } : c)));
}

/** `arranged` with one column shown or hidden. */
export function toggleColumn(arranged: readonly ArrangedColumn[], key: string, shown: boolean): ColumnChoice {
  return choiceOf(arranged.map((c) => (c.key === key && !c.fixed && !c.everyone ? { ...c, shown } : c)));
}

/**
 * `arranged` with one column moved past its next shown neighbour on the left
 * (-1) or right (1), the way the header's ⋯ moves it. Past an end: unchanged.
 */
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
 * The columns of one of the LIST_COLUMNS lists, built-in then the admin's own,
 * as the Options menu and the table read them. `hidden` is the team's
 * (`hiddenColumnsWithFields`); the name column is fixed.
 */
export function listColumns(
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

/**
 * What one list page draws from the team's settings and the person's cookie:
 * the arranged columns for the menu, the hidden set to gate built-in cells
 * with (the team's plus the person's), the custom fields to draw as columns,
 * in order, and the order every cell is sorted by (`arrangeCells`).
 */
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
 * A column's filter, as the list's Filter menu offers it (Corwin:
 * "filter from its menu"): the address param it sets and its values. The
 * heading's menu writes the same param, so the filter bar, a saved view and
 * the heading all show one filter.
 */
export type ColumnFilter = {
  param: string;
  options: readonly { value: string; label: string }[];
  /** A money column's currencies: its heading also takes "At least" any amount, as `<currency>:<whole units>`. */
  atLeast?: readonly string[];
  /** A number, date or text column's heading takes a typed range or words, as the Filter menu's `entry`. */
  entry?: { kind: "text" | "number" | "date"; units?: readonly string[] };
};

/**
 * The list's Filter menu facets as column filters: `byColumn` names the
 * column each facet filters ({ location: "region" }); an admin's own fields
 * (`cf.<key>`) are their own facet's name and need no entry.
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
