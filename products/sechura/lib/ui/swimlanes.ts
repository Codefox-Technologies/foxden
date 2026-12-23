import type { Actor } from "@/lib/access/actor";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Condition, Operand } from "@/lib/core/query/ast";
import { groupCounts, groupSummaries, listRecords, type ListQuery, type ListResult } from "@/lib/core/query/list";
import type { BoardRow, FieldDef, Id, ObjectTypeDef, StageDef } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { columnQuery, context, listOn, shownColumns, statusFieldOf, withLinks, type KanbanColumn } from "./board-data";
import { attachLinkCells } from "./link-cells";
import { coversFor, type Cover } from "./covers";
import { stagesOf } from "./filter-facets";
import { groupCondition, groupIdentity } from "./sections";
import type { Params, ViewState } from "./view-state";

/**
 * Every read is over the kanban's own query AND the lane's value, so a lane can only hold cards the plain
 * kanban would show. One count for the whole board, then one small page per non-empty cell of the first
 * EAGER_LANES lanes; later lanes are counted but load when opened.
 */
export const LANE_PAGE = 10;
export const EAGER_LANES = 4;

export interface Lane { key: unknown; count: number; columns: KanbanColumn[]; loaded: boolean }

const and = (a: Condition | null | undefined, b: Condition): Condition => (a ? { all: [a, b] } : b);

/** Stages and options; the empty lane last. */
function laneOrder(defs: ObjectTypeDef, groupBy: Operand): (key: unknown) => number {
  const f = "field" in groupBy ? defs.fields.find((x) => x.key === groupBy.field) : undefined;
  const order: unknown[] = f?.type === "status" ? stagesOf(defs, f).map((s) => s.key)
    : f?.type === "select" ? (f.options.choices ?? []).map((c) => c.id)
    : f?.type === "checkbox" ? [true, false] : [];
  return (k) => (k === null || k === undefined ? 1e9 : order.includes(k) ? order.indexOf(k) : order.length);
}

function cellQuery(board: BoardRow, defs: ObjectTypeDef, state: ViewState, field: FieldDef, stage: StageDef | null, laneKey: unknown, cursor?: string | null): ListQuery {
  const q = columnQuery(board, state, field.key, stage, cursor);
  return { ...q, filter: and(q.filter, groupCondition(defs, state.groupBy!, laneKey)), limit: LANE_PAGE };
}

/** null: no stage. */
type StageCounts = Map<unknown, number>;

async function laneColumns(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, state: ViewState, field: FieldDef, laneKey: unknown, hidden: ReadonlySet<string>, counts: StageCounts): Promise<KanbanColumn[]> {
  const stages: Array<StageDef | null> = stagesOf(defs, field).filter((x) => !hidden.has(x.key));
  if (counts.get(null)) stages.push(null);
  // Independent reads of one snapshot, sent together.
  return Promise.all(stages.map(async (stage) => {
    const n = counts.get(stage?.key ?? null) ?? 0;
    const page: ListResult = n ? await listRecords(tx, actor, cellQuery(board, defs, state, field, stage, laneKey)) : { rows: [], nextCursor: null };
    return { stage, count: n, ...page };
  }));
}

/** `hidden`: stage keys the view leaves out as columns. */
export async function loadLanes(tx: Tx, actor: Actor, board: BoardRow, defs: ObjectTypeDef, state: ViewState, field: FieldDef, hidden: readonly string[] = []): Promise<Lane[]> {
  const base: ListQuery = { boardIds: [board.id], filter: state.filter, search: state.search || undefined };
  // A checkbox's null and false read as one lane ("Not ticked").
  const f = "field" in state.groupBy! ? defs.fields.find((x) => x.key === (state.groupBy as { field: string }).field) : undefined;
  const merged = new Map<string, { key: unknown; count: number; stages: StageCounts }>();
  for (const g of await groupSummaries(tx, actor, base, state.groupBy!, { distribution: field.key })) {
    const key = f?.type === "checkbox" ? g.key === true : g.key ?? null;
    const k = groupIdentity(defs, state.groupBy!, key); // Spellings that read as one value are one lane
    const hit = merged.get(k);
    const lane = hit ?? { key, count: 0, stages: new Map() };
    lane.count += g.count;
    for (const s of g.stages ?? []) lane.stages.set(s.stage, (lane.stages.get(s.stage) ?? 0) + s.count);
    if (!hit) merged.set(k, lane);
  }
  const rank = laneOrder(defs, state.groupBy!);
  const lanes = [...merged.values()].sort((a, b) => rank(a.key) - rank(b.key));
  const out: Lane[] = [];
  const shut = new Set(hidden);
  for (const [i, { stages, ...l }] of lanes.entries())
    out.push(i < EAGER_LANES ? { ...l, columns: await laneColumns(tx, actor, board, defs, state, field, l.key, shut, stages), loaded: true } : { ...l, columns: [], loaded: false });
  return out;
}

const laneKeyOk = (k: unknown) => k === null || ["string", "number", "boolean"].includes(typeof k);

async function laneContext(tx: Tx, actor: Actor, key: string, params: Params, laneKey: unknown) {
  const c = await context(tx, actor, key, params);
  if (c.view.kind !== "kanban" || !c.state.groupBy) throw new DomainError("validation", "That view has no swimlanes.");
  if (!laneKeyOk(laneKey)) throw new DomainError("validation", "That isn't a lane of this view.");
  return { ...c, field: statusFieldOf(c.view, c.defs) };
}

/** `laneKey` is only ever a value in a condition. */
export async function loadLane(tx: Tx, actor: Actor, key: string, params: Params, laneKey: unknown): Promise<{ columns: KanbanColumn[]; covers: Record<Id, Cover> }> {
  const { board, defs, view, state, field } = await laneContext(tx, actor, key, params, laneKey);
  const base: ListQuery = { boardIds: [board.id], filter: and(state.filter, groupCondition(defs, state.groupBy!, laneKey)), search: state.search || undefined };
  const counts: StageCounts = new Map((await groupCounts(tx, actor, base, { field: field.key })).map((g) => [g.key ?? null, g.count]));
  const columns = await laneColumns(tx, actor, board, defs, state, field, laneKey, new Set(view.definition.kanban?.hidden ?? []), counts);
  await attachLinkCells(tx, actor, defs, columns.flatMap((c) => c.rows), shownColumns(view, state));
  return { columns, covers: await coversFor(tx, defs, columns.flatMap((c) => c.rows), view.definition.kanban?.coverField) };
}

/** A cell is a stage within a lane. */
export async function loadLaneCell(tx: Tx, actor: Actor, key: string, params: Params, laneKey: unknown, stageId: Id | null, cursor: string, want?: number): Promise<ListResult & { covers: Record<Id, Cover> }> {
  const { board, defs, view, state, field } = await laneContext(tx, actor, key, params, laneKey);
  const stage = stageId === null ? null : stagesOf(defs, field).find((s) => s.id === stageId);
  if (stage === undefined) throw notFound("column");
  const page = await withLinks(tx, actor, defs, view, state, await listOn(tx, actor, cellQuery(board, defs, state, field, stage, laneKey, cursor), want));
  return { ...page, covers: await coversFor(tx, defs, page.rows, view.definition.kanban?.coverField) };
}
