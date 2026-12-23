import type { FieldDef, Id, RecordRow, StageDef } from "@/lib/core/types";
import type { Col } from "./kanban-model";
import { keepLinkCells } from "./link-chips";

/**
 * Library-free. A card's place is its status (the column) and its lane field's value; keys compare by
 * JSON, so null, booleans and ids are all lane keys.
 */
export interface LaneState { key: unknown; count: number; cols: Col[]; loaded: boolean }

export const laneId = (k: unknown): string => JSON.stringify(k ?? null);

/** The lane's key is the field's API value. */
export const LANE_WRITABLE: readonly string[] = ["status", "select", "person", "team", "checkbox"];

/** A checkbox's unset reads as not ticked. */
export function laneKeyOf(row: RecordRow, laneField: FieldDef): unknown {
  const v = row.values[laneField.key];
  return laneField.type === "checkbox" ? v === true : v ?? null;
}

/** Undefined when it can't: a status lane field can't be emptied. */
export function laneWrite(laneField: FieldDef | null, laneKey: unknown): { value: unknown } | undefined {
  if (!laneField || !LANE_WRITABLE.includes(laneField.type)) return undefined;
  if (laneKey === null || laneKey === undefined) return laneField.type === "status" ? undefined : { value: null };
  return { value: laneKey };
}

const withoutRow = (cols: Col[], id: Id): Col[] =>
  cols.map((c) => (c.rows.some((r) => r.id === id) ? { ...c, count: c.count - 1, rows: c.rows.filter((r) => r.id !== id) } : c));

export function findCard(lanes: readonly LaneState[], id: Id): { lane: LaneState; col: Col; row: RecordRow } | null {
  for (const lane of lanes) for (const col of lane.cols) {
    const row = col.rows.find((r) => r.id === id);
    if (row) return { lane, col, row };
  }
  return null;
}

/** A row whose lane isn't on screen (or isn't loaded) leaves the board, with the counts kept true. */
export function placeInLanes(lanes: LaneState[], next: RecordRow, statusKey: string, laneOf: (r: RecordRow) => unknown): LaneState[] {
  const from = findCard(lanes, next.id);
  // A write's row carries no link cells: keep the card's.
  const old = from?.col.rows.find((r) => r.id === next.id);
  const row = old ? keepLinkCells(old, next) : next;
  const lid = laneId(laneOf(row));
  const stage = (row.values[statusKey] as string | null | undefined) ?? null;
  if (from && laneId(from.lane.key) === lid && (from.col.stage?.key ?? null) === stage)
    return lanes.map((l) => (l !== from.lane ? l : { ...l, cols: l.cols.map((c) => (c !== from.col ? c : { ...c, rows: c.rows.map((r) => (r.id === row.id ? row : r)) })) }));
  // Take every copy out first: a lane re-read can race an optimistic move.
  return lanes.map((l) => {
    const held = l.cols.reduce((n, c) => n + (c.rows.some((r) => r.id === row.id) ? 1 : 0), 0);
    let cols = held ? withoutRow(l.cols, row.id) : l.cols;
    let count = l.count - held;
    if (laneId(l.key) === lid && l.loaded) {
      count += 1;
      cols = cols.map((c) => ((c.stage?.key ?? null) === stage ? { ...c, count: c.count + 1, rows: [row, ...c.rows] } : c));
    } else if (laneId(l.key) === lid) count += 1;
    return count === l.count && cols === l.cols ? l : { ...l, count, cols };
  });
}

/** The row's values change as the server will make them. Null for a no-op. */
export function moveAcross(lanes: LaneState[], recordId: Id, to: { laneKey: unknown; stage: StageDef }, statusKey: string, laneField: FieldDef | null): LaneState[] | null {
  const from = findCard(lanes, recordId);
  if (!from) return null;
  const sameLane = laneId(from.lane.key) === laneId(to.laneKey);
  if (sameLane && from.col.stage?.key === to.stage.key) return null;
  const values = { ...from.row.values, [statusKey]: to.stage.key };
  if (!sameLane) {
    const w = laneWrite(laneField, to.laneKey);
    if (!w || !laneField) return null;
    values[laneField.key] = w.value;
  }
  return placeInLanes(lanes, { ...from.row, values }, statusKey, () => to.laneKey);
}

/** Lane keys travel as JSON. */
export function laneDropFrom(
  source: Record<string | symbol, unknown>,
  targets: ReadonlyArray<{ data: Record<string | symbol, unknown> }>,
  stages: StageDef[],
): { recordId: Id; stage: StageDef; laneKey: unknown } | null {
  if (source.kind !== "wl-card" || typeof source.recordId !== "string") return null;
  const target = targets.find((t) => t.data.kind === "wl-cell")?.data;
  const stage = stages.find((s) => s.key === target?.stageKey);
  if (!stage || typeof target?.laneKey !== "string") return null;
  return { recordId: source.recordId, stage, laneKey: JSON.parse(target.laneKey) as unknown };
}
