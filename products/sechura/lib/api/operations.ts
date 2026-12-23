import { sql } from "drizzle-orm";
import { readWorkspaceSettings } from "@/lib/core/workspace/settings";
import { clientAccountKeys, mayListClientAccounts } from "@/lib/clients/accounts";
import { listFolders } from "@/lib/core/workspace/folders";
import type { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { capabilitiesOf } from "@/lib/access/capabilities";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Place } from "@/lib/core/records/rank";
import { DomainError, notFound } from "@/lib/core/errors";
import { MAX_DEPTH } from "@/lib/core/query/compile";
import { groupCounts, listableBoardIds, listRecords } from "@/lib/core/query/list";
import type { Condition, Operand, SortSpec } from "@/lib/core/query/ast";
import {
  archiveRecord, createRecord, linkRecords, moveRecordBoard, moveRecordStage, placeRecord, restoreRecord, unlinkRecords, updateRecord,
  type CommandContext,
} from "@/lib/core/records/commands";
import { bookingClash } from "@/lib/core/time/bookings";
import { getRecord } from "@/lib/core/records/read";
import { readableLinkCells } from "@/lib/core/records/links";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import type { CardLayout } from "@/lib/core/card/layout";
import { isUuid } from "@/lib/ids";
import { commentOnRecord } from "./comments";
import { ApiError } from "./errors";
import { boardByKey, readableIds, resolveRecordRef, typeByKey, visibleTypeIds } from "./lookups";
import { recordsWire, recordViewWire, workspaceWire } from "./present";
import { rolesOf } from "@/lib/core/roles";
import {
  ArchiveInput, CommentInput, CreateInput, DescribeInput, FindInput, GetInput, issuesText, isValidConditionShape,
  LinkInput, MoveBoardInput, MoveStageInput, PlaceInput, UpdateInput,
} from "./schemas";

/**
 * REST and MCP both call these, so the two answer the same thing. Nothing here writes a table: writes go
 * through the record commands as the credential's Actor.
 */

function parse<S extends z.ZodType>(schema: S, raw: unknown): z.infer<S> {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return r.data;
}

const invalid = (m: string) => new DomainError("validation", m);
const operandOf = (o: { field?: string; attr?: string }): Operand =>
  (o.field !== undefined ? { field: o.field } : { attr: o.attr as never });

function command<T>(actor: Actor, fn: (ctx: CommandContext, scope: AccessScope) => Promise<T>): Promise<T> {
  return withCommandTx(async (tx) => fn({ tx, actor }, await loadAccessScope(tx, actor)));
}

async function written(tx: Tx, actor: Actor, row: RecordRow) {
  const scope = await loadAccessScope(tx, actor);
  const defs = await loadTypeDefs(tx, row.objectTypeId);
  return (await recordsWire(tx, scope, defs, [row]))[0]!;
}

/** Readability first, so no later check can tell an unreadable record from a missing one. */
async function readableRecord(tx: Tx, scope: AccessScope, ref: string): Promise<Id> {
  const id = await resolveRecordRef(tx, scope, ref);
  if (!(await readableIds(tx, scope, [id])).has(id)) throw notFound();
  return id;
}

/** A machine caller can send a cheap-to-write, expensive-to-run query. `wireError` answers a timeout 503. */
export const API_STATEMENT_TIMEOUT_MS = 5_000;
export function apiRead<T>(fn: (tx: Tx) => Promise<T>, timeoutMs = API_STATEMENT_TIMEOUT_MS): Promise<T> {
  return withReadSnapshot(async (tx) => {
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`));
    return fn(tx);
  });
}

/**
 * An iterative walk before anything recursive sees the condition, so a deeply nested body is a 422 and
 * never a stack overflow. Depth counts the way the compiler does.
 */
const MAX_CONDITION_NODES = 500;
function checkConditionSize(where: unknown): void {
  const stack: Array<[unknown, number]> = [[where, 0]];
  let nodes = 0;
  while (stack.length) {
    const [x, depth] = stack.pop()!;
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    if (depth > MAX_DEPTH) throw invalid("That condition is nested too deeply.");
    if (++nodes > MAX_CONDITION_NODES) throw invalid(`That condition is too large (at most ${MAX_CONDITION_NODES} parts).`);
    const c = x as Record<string, unknown>;
    for (const list of [c.all, c.any]) if (Array.isArray(list)) for (const y of list) stack.push([y, depth + 1]);
    if (c.not) stack.push([c.not, depth + 1]);
    const linked = c.linked as Record<string, unknown> | undefined;
    if (linked && typeof linked === "object" && linked.where) stack.push([linked.where, depth + 1]);
  }
}

/**
 * A `linked` condition into a type the caller can't see is refused in the words an unknown link field
 * gets, before the compiler runs: its errors would name the hidden type and confirm its field keys.
 */
function refuseHiddenLinks(scope: AccessScope, defs: ObjectTypeDef, where: unknown): void {
  const visible = visibleTypeIds(scope);
  const stack: unknown[] = [where];
  while (stack.length) {
    const x = stack.pop();
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const c = x as Record<string, unknown>;
    for (const list of [c.all, c.any]) if (Array.isArray(list)) stack.push(...list);
    if (c.not) stack.push(c.not);
    const linked = c.linked as { field?: unknown } | undefined;
    if (!linked || typeof linked.field !== "string") continue;
    const f = defs.fields.find((y) => y.key === linked.field && !y.archivedAt);
    const target = f?.options.targetObjectTypeId;
    if (target && !visible.has(target)) throw invalid(`"${linked.field}" isn't a link field.`);
  }
}

/** A board the caller can't read is folded into the missing group. */
function boardGroups(scope: AccessScope, groups: Array<{ key: unknown; count: number }>) {
  const out = new Map<string | null, number>();
  for (const g of groups) {
    const key = scope.grants.has(g.key as Id) ? scope.boards.get(g.key as Id)!.key : null;
    out.set(key, (out.get(key) ?? 0) + g.count);
  }
  return [...out].map(([key, count]) => ({ key, count })).sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : 0));
}

const NIL = "00000000-0000-0000-0000-000000000000";

/**
 * The compiler can't tell a readable parent from a hidden one, so an unreadable parent id becomes one that
 * matches nothing: filtering by a hidden record answers like filtering by a missing one.
 */
async function maskParentIds(tx: Tx, scope: AccessScope, c: unknown): Promise<unknown> {
  const ids: string[] = [];
  const collect = (x: any): void => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x.all)) x.all.forEach(collect);
    if (Array.isArray(x.any)) x.any.forEach(collect);
    if (x.not) collect(x.not);
    if (x.linked?.where) collect(x.linked.where);
    if (x.left?.attr === "parent" && "right" in x)
      for (const v of Array.isArray(x.right) ? x.right : [x.right]) if (typeof v === "string") ids.push(v.toLowerCase());
  };
  collect(c);
  if (!ids.length) return c;
  const ok = await readableIds(tx, scope, ids.filter(isUuid));
  const fix = (v: unknown) => (typeof v === "string" && !ok.has(v.toLowerCase()) ? NIL : v);
  const walk = (x: any): any => { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!x || typeof x !== "object") return x;
    if (Array.isArray(x.all)) return { ...x, all: x.all.map(walk) };
    if (Array.isArray(x.any)) return { ...x, any: x.any.map(walk) };
    if (x.not) return { ...x, not: walk(x.not) };
    if (x.linked?.where) return { ...x, linked: { ...x.linked, where: walk(x.linked.where) } };
    if (x.left?.attr === "parent" && "right" in x) return { ...x, right: Array.isArray(x.right) ? x.right.map(fix) : fix(x.right) };
    return x;
  };
  return walk(c);
}

/** A hidden record's id is folded into the missing group. */
async function maskParentGroups(tx: Tx, scope: AccessScope, groups: Array<{ key: unknown; count: number }>) {
  const ok = await readableIds(tx, scope, groups.map((g) => g.key).filter((k): k is string => typeof k === "string"));
  const out = new Map<unknown, number>();
  for (const g of groups) {
    const key = typeof g.key === "string" && ok.has(g.key) ? g.key : null;
    out.set(key, (out.get(key) ?? 0) + g.count);
  }
  return [...out].map(([key, count]) => ({ key, count })).sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : 0));
}

export async function describeWorkspace(actor: Actor, raw: unknown) {
  parse(DescribeInput, raw);
  return apiRead(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const types: ObjectTypeDef[] = [];
    for (const id of visibleTypeIds(scope)) types.push(await loadTypeDefs(tx, id));
    types.sort((a, b) => a.key.localeCompare(b.key));
    const cards = new Map((await rows<{ id: Id; card: CardLayout }>(tx, sql`
      SELECT id, card FROM board WHERE workspace_id = ${actor.principal.workspaceId} AND card IS NOT NULL`)).map((b) => [b.id, b.card]));
    const s = await readWorkspaceSettings(tx, actor.principal.workspaceId);
    // Only folders a board they read stands in: a name can say what they can't see.
    const live = await listFolders(tx, actor.principal.workspaceId);
    const read = new Set([...scope.grants.keys()].map((id) => scope.boards.get(id)).filter((b) => b && !b.archivedAt).map((b) => b!.folderId));
    const folders = capabilitiesOf(actor).has("config.propose") ? live : live.filter((f) => read.has(f.id));
    return workspaceWire(scope, types, cards, {
      workspace: { name: s.name, timezone: s.timezone, locale: s.locale, weekStart: s.weekStart, currency: s.currency, linkExpiryDays: s.linkExpiryDays,
        workingHours: s.hours ? { calendar: s.hours.calendar, name: s.hours.name } : null },
      folders: folders.map((f) => ({ id: f.id, key: f.key, name: f.name, position: f.position })),
      // The client each board is for, by key, for whoever may list the accounts.
      clients: mayListClientAccounts(actor) ? await clientAccountKeys(tx, [...scope.boards.values()].flatMap((b) => (b.clientAccountId ? [b.clientAccountId] : []))) : undefined,
    });
  });
}

export async function findRecords(actor: Actor, raw: unknown) {
  const input = parse(FindInput, raw);
  if (!input.board && !input.object_type) throw invalid("Give a board or an object_type.");
  if (input.where !== undefined) {
    checkConditionSize(input.where);
    if (!isValidConditionShape(input.where)) throw invalid("That `where` isn't a valid condition.");
  }
  return apiRead(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    let defs: ObjectTypeDef;
    let boardIds: Id[];
    if (input.board) {
      const b = boardByKey(scope, input.board);
      defs = await loadTypeDefs(tx, b.objectTypeId);
      if (input.object_type && input.object_type !== defs.key) throw invalid(`That board holds ${defs.key} records.`);
      boardIds = [b.id];
    } else {
      defs = await typeByKey(tx, scope, input.object_type!);
      boardIds = await listableBoardIds(tx, scope, defs.id);
    }
    if (input.where !== undefined) refuseHiddenLinks(scope, defs, input.where);
    const q = {
      boardIds,
      filter: ((input.where === undefined ? undefined : await maskParentIds(tx, scope, input.where)) as Condition | undefined) ?? null,
      includeArchived: input.include_archived ?? false,
      search: input.search,
    };
    const sort: SortSpec[] = (input.sort ?? []).map((s) => ({ operand: operandOf(s), dir: s.dir ?? "asc" }));
    const page = await listRecords(tx, actor, { ...q, sort, limit: input.limit ?? 25, cursor: input.cursor ?? null });
    // Readable targets only: the first LINK_CELL_LIMIT, and how many readable ones there are in all.
    const cells = await readableLinkCells(tx, scope, defs, page.rows.map((r) => r.id));
    const out: Record<string, unknown> = {
      records: (await recordsWire(tx, scope, defs, page.rows)).map((r) => {
        const c = Object.entries(cells.get(r.id) ?? {});
        return {
          ...r,
          links: Object.fromEntries(c.map(([k, v]) => [k, v.items.map(({ id, displayId, title }) => ({ id, displayId, title }))])),
          linkTotals: Object.fromEntries(c.map(([k, v]) => [k, v.total])),
        };
      }),
      nextCursor: page.nextCursor,
    };
    if (input.group_by) {
      const op = operandOf(input.group_by);
      const groups = await groupCounts(tx, actor, q, op);
      out.groups = "attr" in op && op.attr === "board"
        ? boardGroups(scope, groups)
        : "attr" in op && op.attr === "parent" ? await maskParentGroups(tx, scope, groups)
        : groups;
    }
    return out;
  });
}

export async function getRecordOp(actor: Actor, raw: unknown) {
  const input = parse(GetInput, raw);
  return apiRead(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const id = await resolveRecordRef(tx, scope, input.record);
    const v = await getRecord(tx, actor, id, scope);
    return recordViewWire(tx, scope, await loadTypeDefs(tx, v.record.objectTypeId), v);
  });
}

export async function createRecordOp(actor: Actor, raw: unknown) {
  const input = parse(CreateInput, raw);
  return command(actor, async (ctx, scope) => {
    const parentId = input.parent ? await resolveRecordRef(ctx.tx, scope, input.parent) : null;
    boardByKey(scope, input.board); // by key only: an id or an unreadable board is not_found
    const row = await createRecord(ctx, { board: input.board, title: input.title, parentId, values: input.values ?? {} });
    return written(ctx.tx, actor, row);
  });
}

export async function updateRecordOp(actor: Actor, raw: unknown) {
  const input = parse(UpdateInput, raw);
  return command(actor, async (ctx, scope) => {
    const recordId = await resolveRecordRef(ctx.tx, scope, input.record);
    const row = await updateRecord(ctx, {
      recordId, title: input.title, set: input.values, clear: input.clear, expectedVersion: input.expected_version,
    });
    return written(ctx.tx, actor, row);
  });
}

export async function moveRecordStageOp(actor: Actor, raw: unknown) {
  const input = parse(MoveStageInput, raw);
  return command(actor, async (ctx, scope) => {
    const recordId = await readableRecord(ctx.tx, scope, input.record);
    let statusField = input.status_field;
    if (!statusField) {
      const { record } = await getRecord(ctx.tx, actor, recordId, scope);
      const defs = await loadTypeDefs(ctx.tx, record.objectTypeId);
      const status = defs.fields.filter((f) => f.type === "status" && !f.archivedAt && !scope.rules.hidden.has(f.id));
      const roles = rolesOf(defs);
      if (roles.chosen.status && roles.status && status.includes(roles.status)) status.splice(0, status.length, roles.status);
      if (status.length !== 1)
        throw invalid(status.length ? `Name the status_field: ${defs.name} has ${status.map((f) => f.key).join(", ")}.` : `${defs.name} has no status field.`);
      statusField = status[0]!.key;
    }
    const row = await moveRecordStage(ctx, { recordId, statusField, stage: input.stage, expectedVersion: input.expected_version });
    return written(ctx.tx, actor, row);
  });
}

export async function moveRecordBoardOp(actor: Actor, raw: unknown) {
  const input = parse(MoveBoardInput, raw);
  return command(actor, async (ctx, scope) => {
    const recordId = await readableRecord(ctx.tx, scope, input.record);
    boardByKey(scope, input.board);
    const row = await moveRecordBoard(ctx, { recordId, toBoard: input.board, expectedVersion: input.expected_version });
    return written(ctx.tx, actor, row);
  });
}

/** A record the caller can't read, moved or used as the neighbour, answers the fixed not-found. */
export async function placeRecordOp(actor: Actor, raw: unknown) {
  const input = parse(PlaceInput, raw);
  if ([input.before, input.after, input.position].filter((x) => x !== undefined).length !== 1)
    throw new ApiError(422, "validation", "Give exactly one of `before`, `after` and `position`.");
  return command(actor, async (ctx, scope) => {
    const recordId = await readableRecord(ctx.tx, scope, input.record);
    const place: Place = input.position ? { to: input.position }
      : input.before ? { before: await readableRecord(ctx.tx, scope, input.before) } : { after: await readableRecord(ctx.tx, scope, input.after!) };
    return written(ctx.tx, actor, await placeRecord(ctx, { recordId, place }));
  });
}

async function editLink(actor: Actor, raw: unknown, add: boolean) {
  const input = parse(LinkInput, raw);
  return command(actor, async (ctx, scope) => {
    const recordId = await readableRecord(ctx.tx, scope, input.record);
    const targetId = await resolveRecordRef(ctx.tx, scope, input.target);
    const row = await (add ? linkRecords : unlinkRecords)(ctx, { recordId, field: input.field, targetId });
    return written(ctx.tx, actor, row);
  });
}
export const linkRecordsOp = (actor: Actor, raw: unknown) => editLink(actor, raw, true);
export const unlinkRecordsOp = (actor: Actor, raw: unknown) => editLink(actor, raw, false);

export async function archiveRecordOp(actor: Actor, raw: unknown) {
  const input = parse(ArchiveInput, raw);
  return command(actor, async (ctx, scope) => {
    const row = await archiveRecord(ctx, { recordId: await resolveRecordRef(ctx.tx, scope, input.record) });
    return written(ctx.tx, actor, row);
  });
}

export async function restoreRecordOp(actor: Actor, raw: unknown) {
  const input = parse(ArchiveInput, raw);
  return command(actor, async (ctx, scope) => {
    const row = await restoreRecord(ctx, { recordId: await resolveRecordRef(ctx.tx, scope, input.record) });
    return { ...await written(ctx.tx, actor, row), bookingClash: await bookingClash(ctx.tx, actor, [row.id]) };
  });
}

export async function commentOnRecordOp(actor: Actor, raw: unknown) {
  const input = parse(CommentInput, raw);
  return command(actor, async (ctx, scope) => {
    const recordId = await resolveRecordRef(ctx.tx, scope, input.record);
    return { comment: await commentOnRecord(ctx, { recordId, body: input.body, visibility: input.visibility ?? "internal" }) };
  });
}
