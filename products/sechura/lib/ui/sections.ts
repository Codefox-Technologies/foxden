import type { Actor } from "@/lib/access/actor";
import { specFor } from "@/lib/core/fields/registry";
import { normalise } from "@/lib/core/normalise";
import type { Condition, Operand } from "@/lib/core/query/ast";
import { groupSummaries, listRecords, type GroupSummary, type ListQuery, type ListResult } from "@/lib/core/query/list";
import type { BoardRow, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { SummaryKind } from "@/lib/core/views/types";
import { footerKinds } from "./footer";
export { defaultSummary, footerKinds } from "./footer";
import type { Tx } from "@/lib/db/tx";
import type { ViewState } from "./view-state";

/**
 * Each group is its own section with its own query (the view's filter AND the group's value), its own
 * cursor, and a summary over the WHOLE group. Every read is listRecords / groupSummaries, so a section can
 * only hold rows the table itself would.
 */
export const GROUP_PAGE = 25;
/**
 * Sections whose first rows load with the page; the table fetches each later one as it scrolls into view.
 * Twelve made a 49-column board's page carry about 300 KB of rows nobody sees at first paint.
 */
export const EAGER_GROUPS = 4;
/** And no more of them than it takes to fill a tall first screen. */
export const EAGER_ROWS = 40;

/** In order: the first, then more while fewer than EAGER_ROWS rows are loaded, at most EAGER_GROUPS. */
export function eagerSections(counts: readonly number[]): boolean[] {
  let rows = 0;
  return counts.map((n, i) => {
    const eager = i < EAGER_GROUPS && (i === 0 || rows < EAGER_ROWS);
    if (eager) rows += Math.min(n, GROUP_PAGE);
    return eager;
  });
}

export interface Section {
  key: unknown;
  count: number;
  summary: GroupSummary;
  rows: RecordRow[];
  nextCursor: string | null;
  /** Its rows haven't been asked for. */
  loaded: boolean;
}

const and = (a: Condition | null | undefined, b: Condition): Condition => (a ? { all: [a, b] } : b);

/** A tick box is never empty (its column is NOT NULL), so it is one or the other. */
export function groupCondition(defs: ObjectTypeDef, groupBy: Operand, key: unknown): Condition {
  const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field) : undefined;
  if (f?.type === "checkbox") return { op: "eq", left: groupBy, right: !!key };
  if (key === null || key === undefined) return { op: "is_empty", left: groupBy };
  return { op: "eq", left: groupBy, right: key as string | number | boolean };
}

/**
 * Text compares case- and accent-blind (`eq` matches "Cafe" and "Café" alike), so stored spellings that
 * read as one value are one group, under the first spelling.
 */
export function groupIdentity(defs: ObjectTypeDef, groupBy: Operand, key: unknown): string {
  const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field) : undefined;
  return JSON.stringify(f && typeof key === "string" && specFor(f).kind === "text" ? normalise(key) : key ?? null);
}

export function sectionQuery(board: BoardRow, defs: ObjectTypeDef, state: ViewState, key: unknown, cursor?: string | null): ListQuery {
  return {
    boardIds: [board.id], filter: and(state.filter, groupCondition(defs, state.groupBy!, key)), sort: state.sort,
    limit: GROUP_PAGE, cursor: cursor ?? null, search: state.search || undefined,
  };
}

export function summaryWants(defs: ObjectTypeDef, columns: readonly string[], groupBy: Operand, chosen: Readonly<Record<string, SummaryKind>> = {}) {
  const kinds = footerKinds(defs, columns, groupBy, chosen);
  const of = (k: SummaryKind) => [...kinds].filter(([, v]) => v === k).map(([key]) => key);
  const isStatus = (key: string) => defs.fields.find((f) => f.key === key)?.type === "status";
  const dists = of("distribution");
  return {
    sum: of("sum"),
    span: of("span"),
    // `distribution` is the first status; every other split comes back in `splits`.
    distribution: dists.find(isStatus) ?? null,
    splits: dists,
    stats: [...kinds].flatMap(([key, v]) => (v === "avg" || v === "min" || v === "max" || v === "count" ? [{ key, agg: v }] : [])),
  };
}

/** A dropdown's options, a status's stages; "not set" last. */
export function orderSections<T extends { key: unknown }>(defs: ObjectTypeDef, groupBy: Operand, sections: T[]): T[] {
  const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field) : undefined;
  if (!f || (f.type !== "select" && f.type !== "status")) return sections;
  const order = new Map<unknown, number>(f.type === "select"
    ? (f.options.choices ?? []).map((c, i) => [c.id, i])
    : [...(defs.stages.get(f.id) ?? [])].sort((a, b) => a.position - b.position).map((st, i) => [st.key, i]));
  const rank = (k: unknown) => (k === null || k === undefined ? 1e9 : order.get(k) ?? 1e8);
  return [...sections].sort((a, b) => rank(a.key) - rank(b.key));
}

/** A checkbox's null and false. */
function merge(a: GroupSummary, b: GroupSummary): GroupSummary {
  const sums = { ...a.sums };
  for (const [k, v] of Object.entries(b.sums)) sums[k] = v === null ? sums[k] ?? null : (sums[k] ?? 0) + v;
  const spans = { ...a.spans };
  for (const [k, v] of Object.entries(b.spans)) {
    const c = spans[k];
    const lo = [c?.min, v.min].filter((x): x is string => !!x).sort();
    const hi = [c?.max, v.max].filter((x): x is string => !!x).sort();
    spans[k] = { min: lo[0] ?? null, max: hi.at(-1) ?? null };
  }
  const stages = a.stages && b.stages ? [...a.stages, ...b.stages].reduce<Array<{ stage: string | null; count: number }>>((out, s) => {
    const hit = out.find((x) => x.stage === s.stage);
    if (hit) hit.count += s.count; else out.push({ ...s });
    return out;
  }, []) : a.stages;
  const stats = a.stats || b.stats ? Object.fromEntries(Object.keys({ ...a.stats, ...b.stats }).map((k) => {
    const x = a.stats?.[k] ?? null, y = b.stats?.[k] ?? null;
    // Counts add; an average, minimum or maximum of two partial groups is taken from the larger.
    return [k, k.endsWith(":count") ? Number(x ?? 0) + Number(y ?? 0) : a.count >= b.count ? x ?? y : y ?? x];
  })) : undefined;
  const splits = a.splits || b.splits ? Object.fromEntries(Object.keys({ ...a.splits, ...b.splits }).map((k) => {
    const out: Array<{ value: unknown; count: number }> = [];
    for (const p of [...(a.splits?.[k] ?? []), ...(b.splits?.[k] ?? [])]) {
      const hit = out.find((x) => JSON.stringify(x.value) === JSON.stringify(p.value));
      if (hit) hit.count += p.count; else out.push({ ...p });
    }
    return [k, out];
  })) : undefined;
  return { key: a.key, count: a.count + b.count, sums, spans, stages, ...(stats ? { stats } : {}), ...(splits ? { splits } : {}) };
}

/** The ones that aren't archived. */
export function labelKeys(defs: ObjectTypeDef, groupBy: Operand): unknown[] {
  const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field) : undefined;
  if (f?.type === "status") return (defs.stages.get(f.id) ?? []).filter((s) => !s.archivedAt).map((s) => s.key);
  if (f?.type === "select") return (f.options.choices ?? []).filter((c) => !c.archived).map((c) => c.id);
  return [];
}

/**
 * `emptyLabels`: a label nobody has used yet is an empty group to add into. Not under a search or a
 * filter, where an empty group only says "nothing here".
 */
export async function loadSections(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, state: ViewState, columns: readonly string[], base: ListQuery,
  chosen: Readonly<Record<string, SummaryKind>> = {}, opts: { emptyLabels?: boolean } = {}): Promise<Section[]> {
  let summaries: GroupSummary[] = [];
  for (const s of await groupSummaries(tx, actor, base, state.groupBy!, summaryWants(defs, columns, state.groupBy!, chosen))) {
    const k = groupIdentity(defs, state.groupBy!, s.key);
    const at = summaries.findIndex((x) => groupIdentity(defs, state.groupBy!, x.key) === k);
    if (at >= 0) summaries[at] = merge(summaries[at]!, s); else summaries.push(s);
  }
  if (opts.emptyLabels && !state.filter && !state.search) {
    for (const key of labelKeys(defs, state.groupBy!)) if (!summaries.some((x) => x.key === key)) summaries.push({ key, count: 0, sums: {}, spans: {}, stages: null });
  }
  summaries = orderSections(defs, state.groupBy!, summaries);
  // An empty group takes none of the eager places.
  const eagerOf = eagerSections(summaries.filter((x) => x.count > 0).map((x) => x.count));
  let j = 0;
  const eager = summaries.map((x) => (x.count > 0 ? eagerOf[j++]! : true));
  // Independent reads of one snapshot, sent together. An empty one reads nothing.
  const pages = await Promise.all(summaries.map((summary, i): Promise<ListResult> => (eager[i] && summary.count > 0
    ? listRecords(tx, actor, sectionQuery(board, defs, state, summary.key)) : Promise.resolve({ rows: [], nextCursor: null }))));
  return summaries.map((summary, i) => ({ key: summary.key, count: summary.count, summary, rows: pages[i]!.rows, nextCursor: pages[i]!.nextCursor, loaded: eager[i]! || summary.count === 0 }));
}
