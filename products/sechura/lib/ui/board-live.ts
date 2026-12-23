import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import type { Condition, Operand } from "@/lib/core/query/ast";
import { isCalculated } from "./field-kinds";
import { definitionSettingFields, type ViewDefinition, type ViewKind } from "@/lib/core/views/types";
import type { BoardPageData } from "./board-data";

/**
 * The record ids to watch, so one that stops being readable is `revoked` and a change to one arriving
 * without a board id re-reads the view. A form doesn't listen: it shows no records and would lose what
 * someone is typing.
 */
/**
 * Only then can a recalculation off screen change what the view shows; otherwise it is ignored (a backfill
 * of AI values would re-read the page several times a second).
 */
export function viewReadsCalculated(
  defs: ObjectTypeDef, state: { filter: Condition | null; sort: ReadonlyArray<{ operand: Operand }>; groupBy: Operand | null },
  definition?: ViewDefinition,
): boolean {
  const calc = (o: Operand | undefined) => !!o && "field" in o && defs.fields.some((f) => f.key === o.field && isCalculated(f));
  // One placed by a calculated field moves a record on screen when it recalculates, wherever it was.
  if (definition && definitionSettingFields(definition).some((k) => calc({ field: k }))) return true;
  const walk = (c: Condition | null | undefined): boolean => {
    if (!c || typeof c !== "object") return false;
    if ("all" in c) return c.all.some(walk);
    if ("any" in c) return c.any.some(walk);
    if ("not" in c) return walk(c.not);
    if ("linked" in c) return true; // Conservative: a linked condition may read anything over there
    return "left" in c && calc(c.left as Operand);
  };
  return walk(state.filter) || state.sort.some((s) => calc(s.operand)) || calc(state.groupBy ?? undefined);
}

/** `want` rows from `cursor` (null: from its start). */
export interface GroupTail { key: unknown; cursor: string | null; want: number }
interface Paged { rows: RecordRow[]; nextCursor?: string | null; loaded?: boolean }
const sameKey = (key: unknown) => JSON.stringify(key ?? null);

/**
 * A re-read brings the first groups' first pages only. Rows loaded past them stay on screen, and `tails`
 * is what to read again behind them.
 */
export function keepLoaded<G extends Paged>(fresh: G[], had: readonly G[], keyOf: (g: G) => unknown): { groups: G[]; tails: GroupTail[] } {
  const old = new Map(had.map((g) => [sameKey(keyOf(g)), g]));
  const shown = new Set(fresh.flatMap((g) => g.rows.map((r) => r.id)));
  const tails: GroupTail[] = [];
  const groups = fresh.map((g) => {
    const was = old.get(sameKey(keyOf(g)));
    const loaded = g.loaded !== false;
    const rest = was && (!loaded || g.nextCursor) && was.rows.length > g.rows.length ? was.rows.filter((r) => !shown.has(r.id)) : [];
    if (!rest.length) return g;
    tails.push({ key: keyOf(g) ?? null, cursor: loaded ? g.nextCursor ?? null : null, want: rest.length });
    return { ...g, rows: [...g.rows, ...rest], nextCursor: was!.nextCursor, ...(loaded ? {} : { loaded: true }) };
  });
  return { groups, tails };
}

/**
 * `fresh` is the group as the re-read brought it and `kept` as keepLoaded drew it. More loaded meanwhile
 * is newer than this, and a row edited meanwhile keeps the edit.
 */
export function withTail<G extends Paged>(now: G, fresh: G | undefined, kept: G | undefined, page: { rows: RecordRow[]; nextCursor: string | null }): G {
  if (!kept || now.rows.length > kept.rows.length) return now;
  const first = new Set(fresh?.rows.map((r) => r.id));
  const tail = new Set(kept.rows.map((r) => r.id).filter((id) => !first.has(id)));
  const mine = new Map(now.rows.map((r) => [r.id, r]));
  const head = now.rows.filter((r) => !tail.has(r.id));
  const has = new Set(head.map((r) => r.id));
  return { ...now, nextCursor: page.nextCursor, rows: [...head, ...page.rows.filter((r) => !has.has(r.id)).map((r) => { const m = mine.get(r.id); return m && m.version >= r.version ? m : r; })] };
}

export const groupAt = <G>(list: readonly G[], keyOf: (g: G) => unknown, key: unknown): G | undefined => list.find((g) => sameKey(keyOf(g)) === sameKey(key));

export function liveTargets(kind: ViewKind, data: Pick<BoardPageData, "kanban" | "calendar" | "timeline" | "workload" | "dispatch"> & Partial<Pick<BoardPageData, "gallery">>, tableRows: RecordRow[],
  /** A grouped table's rows are not in `tableRows`. */
  sections?: ReadonlyArray<{ rows: RecordRow[] }> | null): { listens: boolean; ids: Id[] } {
  switch (kind) {
    case "table": return { listens: true, ids: (sections ? sections.flatMap((s) => s.rows) : tableRows).map((r) => r.id) };
    case "kanban": return { listens: true, ids: [
      ...(data.kanban?.columns.flatMap((c) => c.rows.map((r) => r.id)) ?? []),
      ...(data.kanban?.lanes?.flatMap((l) => l.columns.flatMap((c) => c.rows.map((r) => r.id))) ?? []),
    ] };
    case "gallery": return { listens: true, ids: [...(data.gallery?.rows ?? []), ...(data.gallery?.sections?.flatMap((s) => s.rows) ?? [])].map((r) => r.id) };
    case "calendar": return { listens: true, ids: data.calendar?.items.map((i) => i.id) ?? [] };
    case "timeline": return { listens: true, ids: data.timeline?.items.map((i) => i.id) ?? [] };
    case "workload": return { listens: true, ids: Object.keys(data.workload?.records ?? {}) };
    // Records of the link's target type.
    case "dispatch": return {
      listens: true,
      ids: [...(data.dispatch?.jobs.map((j) => j.id) ?? []), ...(data.dispatch?.unscheduled.map((j) => j.id) ?? []), ...(data.dispatch?.rows.filter((r) => r.kind === "resource").map((r) => r.id) ?? [])],
    };
    case "chart": return { listens: true, ids: [] }; // Aggregates: any change on the board re-reads it
    case "form": return { listens: false, ids: [] };
  }
}
