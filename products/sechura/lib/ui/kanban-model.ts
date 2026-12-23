import type { Id, RecordRow, StageDef } from "@/lib/core/types";
import type { Place } from "@/lib/core/records/rank";
import { keepLinkCells } from "./link-chips";
import { placeIn } from "./manual-order";

/** Library-free. `values` holds the status as a stage KEY, so a card's column is its stage's key. */
export interface Col { stage: StageDef | null; count: number; rows: RecordRow[]; nextCursor?: string | null }

const stageKeyOf = (row: RecordRow, fieldKey: string) => (row.values[fieldKey] as string | null | undefined) ?? null;

const without = (cols: Col[], id: Id): Col[] =>
  cols.map((c) => (c.rows.some((r) => r.id === id) ? { ...c, count: c.count - 1, rows: c.rows.filter((r) => r.id !== id) } : c));

/** To the top of another column; null for a no-op. */
export function moveCard(cols: Col[], recordId: Id, toStageKey: string, fieldKey: string): Col[] | null {
  const from = cols.find((c) => c.rows.some((r) => r.id === recordId));
  if (!from || from.stage?.key === toStageKey || !cols.some((c) => c.stage?.key === toStageKey)) return null;
  const row = from.rows.find((r) => r.id === recordId)!;
  return placeRow(cols, { ...row, values: { ...row.values, [fieldKey]: toStageKey } }, fieldKey);
}

/** Replaces any copy (optimistic or stale). */
export function placeRow(cols: Col[], next: RecordRow, fieldKey: string): Col[] {
  // A write's row carries no link cells: keep the card's.
  const old = cols.flatMap((c) => c.rows).find((r) => r.id === next.id);
  const row = old ? keepLinkCells(old, next) : next;
  const target = stageKeyOf(row, fieldKey);
  const at = cols.findIndex((c) => c.rows.some((r) => r.id === row.id));
  if (at >= 0 && (cols[at]!.stage?.key ?? null) === target)
    return cols.map((c, i) => (i === at ? { ...c, rows: c.rows.map((r) => (r.id === row.id ? row : r)) } : c));
  return without(cols, row.id).map((c) => ((c.stage?.key ?? null) === target ? { ...c, count: c.count + 1, rows: [row, ...c.rows] } : c));
}

/**
 * Taken from wherever it was; the counts follow. Sent to the bottom of a column still paging, it is past
 * the cards loaded there.
 */
export function placeCard(cols: Col[], next: RecordRow, fieldKey: string, place: Place): Col[] {
  const old = cols.flatMap((c) => c.rows).find((r) => r.id === next.id);
  const row = old ? keepLinkCells(old, next) : next;
  const target = stageKeyOf(row, fieldKey);
  return without(cols, row.id).map((c) => ((c.stage?.key ?? null) !== target ? c : {
    ...c, count: c.count + 1, rows: "to" in place && place.to === "bottom" && c.nextCursor ? c.rows : placeIn(c.rows, row, place),
  }));
}

/**
 * Pure. `stageKey` null is "No stage", which accepts no drops. `at`: its index among the column's other
 * cards; null where it already stands or where the column is sorted.
 */
export function dropFrom(
  source: Record<string | symbol, unknown>,
  targets: ReadonlyArray<{ data: Record<string | symbol, unknown> }>,
  stages: StageDef[],
): { recordId: Id; stage: StageDef; at: number | null } | null {
  if (source.kind !== "wl-card" || typeof source.recordId !== "string") return null;
  const target = targets.find((t) => t.data.kind === "wl-column")?.data;
  const stage = stages.find((s) => s.key === target?.stageKey);
  return stage ? { recordId: source.recordId, stage, at: typeof target?.at === "number" ? target.at : null } : null;
}
