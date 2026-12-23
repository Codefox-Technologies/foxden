import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { listableBoardIds, listRecords } from "@/lib/core/query/list";
import { boardsByType } from "@/lib/core/records/link-targets";
import { linkRecords, unlinkRecords } from "@/lib/core/records/commands";
import { LINK_LIST_MAX, linkFieldsOf, readableLinkCells, type LinkCell, type LinkChip } from "@/lib/core/records/links";
import { getRecord } from "@/lib/core/records/read";
import type { FieldDef, Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { resolveBoard } from "./board-data";
import { rolesOf } from "@/lib/core/roles";

/**
 * A linked record the viewer can't read is absent everywhere here: from the chips, the "+N", the picker's
 * list and its search. A cell travels in the row's `values` on the board path only; the API form of a link
 * value is ids on write, `links` on read.
 */
export type { LinkCell, LinkChip };

/** One query per link field. Mutates `rows`: they are this request's own copies. */
export async function attachLinkCells(tx: Tx, actor: Actor, defs: ObjectTypeDef, rows: readonly RecordRow[], keys: readonly string[] | undefined): Promise<void> {
  if (!rows.length || !keys?.length || !linkFieldsOf(defs, keys).length) return;
  const cells = await readableLinkCells(tx, await loadAccessScope(tx, actor), defs, rows.map((r) => r.id), keys);
  for (const r of rows) Object.assign(r.values, cells.get(r.id));
}

/** The record, or the board a filter rule is on; not_found when unreadable. */
async function pickerContext(tx: Tx, actor: Actor, at: { recordId: Id } | { board: string }, field: string): Promise<{ defs: ObjectTypeDef; f: FieldDef }> {
  const typeId = "recordId" in at ? (await getRecord(tx, actor, at.recordId)).record.objectTypeId : (await resolveBoard(tx, actor, at.board)).board.objectTypeId;
  const defs = await loadTypeDefs(tx, typeId);
  const f = linkFieldsOf(defs, [field])[0];
  // A link field a rule hides from the viewer is answered like one that doesn't exist.
  if (!f || (await loadAccessScope(tx, actor)).rules.hidden.has(f.id)) throw new DomainError("validation", `"${field}" isn't a link field.`);
  return { defs, f };
}

const DISPLAY_ID = /^([A-Z][A-Z0-9]{0,7})-(\d{1,15})$/;
export const SEARCH_LIMIT = 20;

/**
 * Only records the viewer can read, on any board, matching `q` by title and text, or exactly by display id
 * ("CLI-12"). Archived records and the record itself are never offered.
 */
export async function searchLinkTargets(tx: Tx, actor: Actor, input: ({ recordId: Id } | { board: string }) & { field: string; q: string }): Promise<LinkChip[]> {
  const { f } = await pickerContext(tx, actor, input, input.field);
  const scope = await loadAccessScope(tx, actor);
  if (!f.options.targetBoardIds)
    return searchType(tx, actor, scope, input, f.options.targetObjectTypeId!);
  const hits: LinkChip[] = [];
  for (const [typeId, boards] of boardsByType(scope, f.options.targetBoardIds))
    hits.push(...await searchType(tx, actor, scope, input, typeId, boards));
  return hits.sort((a, b) => a.title.localeCompare(b.title) || a.displayId.localeCompare(b.displayId)).slice(0, SEARCH_LIMIT);
}

async function searchType(tx: Tx, actor: Actor, scope: Awaited<ReturnType<typeof loadAccessScope>>,
  input: { recordId?: Id; q: string }, typeId: Id, allowed?: Id[]): Promise<LinkChip[]> {
  const target = await loadTypeDefs(tx, typeId);
  const boardIds = (await listableBoardIds(tx, scope, target.id)).filter((id) => !allowed || allowed.includes(id));
  if (!boardIds.length) return [];
  const q = input.q.trim().slice(0, 200);
  const id = DISPLAY_ID.exec(q.toUpperCase());
  const byNumber = id && id[1] === target.numberPrefix ? Number(id[2]) : null;
  const page = await listRecords(tx, actor, {
    boardIds, limit: SEARCH_LIMIT + 1, sort: [{ operand: { attr: "title" }, dir: "asc" }],
    ...(byNumber !== null ? { filter: { op: "eq", left: { attr: "number" }, right: byNumber } } : q ? { search: q } : {}),
  });
  // No colour when the target's status field is hidden from the viewer.
  const main = rolesOf(target).status;
  const status = main && !scope.rules.hidden.has(main.id) ? main : undefined;
  const colourOf = (r: RecordRow) => (status ? target.stages.get(status.id)?.find((s) => s.key === r.values[status.key])?.colour ?? null : null);
  return page.rows.filter((r) => !("recordId" in input) || r.id !== input.recordId).slice(0, SEARCH_LIMIT)
    .map((r) => ({ id: r.id, displayId: r.displayId, title: r.title, colour: colourOf(r),
      ...(allowed && scope.grants.has(r.boardId) ? { boardName: scope.boards.get(r.boardId)?.name } : {}) }));
}

/**
 * Any id the viewer can't read is simply absent, so a shared link holding a hidden record's id names
 * nothing.
 */
export async function linkTargetsById(tx: Tx, actor: Actor, input: { board: string; field: string; ids: Id[] }): Promise<LinkChip[]> {
  const { f } = await pickerContext(tx, actor, { board: input.board }, input.field);
  const out: LinkChip[] = [];
  const scope = await loadAccessScope(tx, actor);
  for (const id of [...new Set(input.ids)].slice(0, 20)) {
    const v = await getRecord(tx, actor, id, scope).catch((e) => { if (isDomainError(e) && e.code === "not_found") return null; throw e; });
    if (!v || v.record.archivedAt) continue;
    if (f.options.targetBoardIds ? !f.options.targetBoardIds.includes(v.record.boardId) || v.board.archivedAt : v.record.objectTypeId !== f.options.targetObjectTypeId) continue;
    out.push({ id, displayId: v.record.displayId, title: v.record.title, colour: null,
      ...(f.options.targetBoardIds && scope.grants.has(v.record.boardId) ? { boardName: v.board.name } : {}) });
  }
  return out;
}

/** Up to LINK_LIST_MAX. */
export async function linkList(tx: Tx, actor: Actor, input: { recordId: Id; field: string }): Promise<LinkCell> {
  const { defs, f } = await pickerContext(tx, actor, { recordId: input.recordId }, input.field);
  const cells = await readableLinkCells(tx, await loadAccessScope(tx, actor), defs, [input.recordId], [f.key], { limit: LINK_LIST_MAX });
  return cells.get(input.recordId)![f.key]!;
}

export async function editLink(actor: Actor, input: { recordId: Id; field: string; targetId: Id; add: boolean }): Promise<RecordRow> {
  const row = await withCommandTx((tx) => (input.add ? linkRecords : unlinkRecords)({ tx, actor, cause: "command" }, { recordId: input.recordId, field: input.field, targetId: input.targetId }));
  await withReadSnapshot(async (tx) => attachLinkCells(tx, actor, await loadTypeDefs(tx, row.objectTypeId), [row], [input.field]));
  return row;
}
