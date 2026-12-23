import { sql, type SQL } from "drizzle-orm";
import { isSystem, loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey, type AccessScope } from "@/lib/access/boards";
import { fieldsReadBy } from "@/lib/access/rules/decide";
import { assertCanWrite, canReadRecord, fieldHidden, fieldReadOnly, mayChangeClientAccount, mayShareWithClient, recordAccessView, type RecordAccessView, type WriteAction } from "@/lib/access/decision";
import { newId } from "@/lib/ids";
import { isStorableText } from "../storable";
import { nextInBatch, oncePerSnapshot, one, pgCode, rows, writeHeld, writeTogether, type Tx } from "@/lib/db/tx";
import { ident } from "../ddl/manager";
import { loadTypeDefs, loadTypeDefsForWrite, typeOfRecord } from "../defs";
import { DomainError, notFound } from "../errors";
import { fieldType, isComputed } from "../fields/registry";
import { entryRuleComputedReads } from "../computed/define";
import { isSettled } from "../computed/settle";
import { hiddenSets, maskComputed } from "../computed/sources";
import { computedWriteHook } from "../computed/invalidate";
import { normaliseForIndex } from "../normalise";
import { compileContextFor } from "../query/list";
import { compileCondition } from "../query/compile";
import type { BoardRow, EventCause, FieldDef, Id, ObjectTypeDef, RecordRow } from "../types";
import { appendRecordEvent, eventParts, type EventFieldChange, type RecordEventKind } from "./events";
import { runWriteHooks, type RecordChange } from "./hooks";
import { syncSearchDoc } from "../search/sync";
import { liveClientAccount } from "@/lib/clients/accounts";
import { assertSameAccountEdge, boardClientOf, boardIsReference, lockClientAccounts, sameAccountViolations, type EdgeEnd } from "@/lib/clients/same-account";
import { maskHiddenParents } from "./read";
import { columnAssignments, columnInserts, hasMultiValues, loadRecords, mapRecord, selectRecord, toApi, valueFields, writeMulti, type LoadedRecord } from "./rows";
import { edgeRank, lockBoardOrder, neighbourRank, rankAtEdge, type Place } from "./order";
import { isRank, rankBetween } from "./rank";
import { isDepType, LAG_MAX, type DepType } from "../schedule/model";

/**
 * THE write path for records: the UI, REST, MCP, imports and automations all call these. Every command runs
 * inside the CALLER's `withCommandTx`. Lock order: type gate → graph/link advisory locks → record rows (FOR NO
 * KEY UPDATE). Access is checked on the record BEFORE and AFTER the change. A change writes ONE record_event
 * with its field history, then runs the write hooks.
 */
export interface CommandContext {
  tx: Tx;
  actor: Actor;
  now?: Date;
  cause?: EventCause;
  causeRef?: string;
  /** An item an automation's checklist step adds: part of its record, so it starts no "when a record is created". */
  checklistItem?: true;
}

export interface RecordInput {
  /** Board key (or id). */
  board: string;
  title: string;
  parentId?: Id | null;
  /** Field key → API value. Link fields take a list of record ids. */
  values?: Record<string, unknown>;
  /**
   * By key or id: set by an admin or an automation, never by a client; never on a reference board's record.
   * Absent or null: the board's own client, or none. On a client's board the record starts hidden from the
   * client.
   */
  clientAccount?: string | null;
  /**
   * A new record goes to the end unless this asks for the top. An import (lib/io/import.ts) passes the key
   * itself, read under the board's order lock.
   */
  place?: "top" | "bottom" | { rank: string };
}

const MAX_DEPTH = 3;
const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

/** Line breaks, tabs and other separators in a title (it is one line everywhere: digests, CSV, notifications). */
const TITLE_BREAKS = /[\r\n\t\v\f\u0085\u2028\u2029]+/g;

function parseTitle(title: unknown): string {
  if (typeof title !== "string" || !title.trim()) throw invalid("A record needs a title.");
  if (!isStorableText(title)) throw invalid("That title contains a character that can't be stored.");
  // Collapsed, not refused: a pasted title with a line break is still that title.
  const t = title.replace(TITLE_BREAKS, " ").trim();
  if (t.length > 500) throw invalid("Titles must be 500 characters or fewer.");
  return t;
}

/**
 * A field hidden from the actor is answered exactly like a field that doesn't exist; one that is read-only for
 * them is refused by name (they can see it).
 */
function writableField(defs: ObjectTypeDef, key: string, scope: AccessScope): FieldDef {
  const f = defs.fields.find((x) => x.key === key);
  if (!f || f.archivedAt || fieldHidden(scope, f.id)) throw invalid(`"${key}" isn't a field of ${defs.name}.`);
  if (isComputed(f)) throw invalid(`${f.name} is calculated and can't be set.`, { field: key });
  if (fieldReadOnly(scope, f.id)) throw new DomainError("forbidden", `${f.name} is read-only for you.`, { field: key, reason: "field_read_only" });
  if (f.conversionId) throw new DomainError("field_converting", `${f.name} is being converted and can't be changed right now.`);
  if (fieldType(f.type).storage === "none") throw invalid(`${f.name} holds no value.`);
  return f;
}

const isEmptyValue = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);

interface ParsedValues {
  /** field id → stored value (column + multi storage) */
  values: Map<Id, unknown>;
  /** field id → target record ids (link storage, forward fields only) */
  links: Map<Id, Id[]>;
}

function parseValues(defs: ObjectTypeDef, input: Record<string, unknown>, scope: AccessScope): ParsedValues {
  const out: ParsedValues = { values: new Map(), links: new Map() };
  for (const [key, raw] of Object.entries(input)) {
    const f = writableField(defs, key, scope);
    const spec = fieldType(f.type);
    const parsed = spec.parse(raw, f, { stages: f.type === "status" ? defs.stages.get(f.id) ?? [] : undefined });
    if (!parsed.ok) throw invalid(parsed.message, { field: key });
    if (spec.storage === "link") {
      if (f.options.inverseOf) throw invalid(`${f.name} is edited from the linked record's side.`, { field: key });
      out.links.set(f.id, (parsed.value as Id[] | null) ?? []);
    } else {
      out.values.set(f.id, parsed.value);
    }
  }
  return out;
}

/**
 * Each person casts or takes back only their own vote: `true` and `false` are read against the stored list
 * under the row lock, so two people voting at once both count.
 */
function voteToggles(defs: ObjectTypeDef, set: Record<string, unknown>, stored: ReadonlyMap<Id, unknown> | null, actor: Actor): void {
  for (const f of defs.fields) {
    if (f.type !== "vote" || typeof set[f.key] !== "boolean") continue;
    const was = ((stored?.get(f.id) as Id[] | null | undefined) ?? []).filter((id) => id !== actor.principal.id);
    set[f.key] = set[f.key] ? [...was, actor.principal.id] : was;
  }
}

/** A vote list that adds or removes anyone but the actor is refused (the System, restoring or repairing, may). */
function assertOwnVotes(defs: ObjectTypeDef, parsed: ParsedValues, stored: ReadonlyMap<Id, unknown> | null, actor: Actor): void {
  if (isSystem(actor)) return;
  for (const [fid, v] of parsed.values) {
    const f = defs.fields.find((x) => x.id === fid);
    if (f?.type !== "vote") continue;
    const before = new Set((stored?.get(fid) as Id[] | null | undefined) ?? []);
    const after = new Set((v as Id[] | null) ?? []);
    const changed = [...before].filter((id) => !after.has(id)).concat([...after].filter((id) => !before.has(id)));
    if (changed.some((id) => id !== actor.principal.id))
      throw new DomainError("forbidden", `You can cast or take back only your own vote on ${f.name}.`, { field: f.key, reason: "own_vote" });
  }
}

/** Written with the write itself, never by a person. `touched` holds field ids, and "title". */
function changedByColumns(defs: ObjectTypeDef, touched: ReadonlySet<string>): FieldDef[] {
  if (!touched.size) return [];
  return defs.fields.filter((f) => f.type === "changed_by" && f.columnName && !f.archivedAt && (f.options.watch ?? []).some((w) => touched.has(w)));
}

/** Defaults for fields not given on create (status: first open stage). */
function applyDefaults(defs: ObjectTypeDef, parsed: ParsedValues): void {
  for (const f of valueFields(defs)) {
    const spec = fieldType(f.type);
    if (spec.storage === "link" || parsed.values.has(f.id)) continue;
    if (f.defaultValue !== null && f.defaultValue !== undefined) {
      const r = spec.parse(f.defaultValue, f, { stages: defs.stages.get(f.id) ?? [] });
      if (r.ok) parsed.values.set(f.id, r.value);
    } else if (f.type === "status") {
      const first = (defs.stages.get(f.id) ?? []).find((s) => s.category === "open" && !s.archivedAt);
      if (first) parsed.values.set(f.id, first.id);
    } else if (f.type === "checkbox") {
      parsed.values.set(f.id, false);
    }
  }
}

/**
 * A field the actor may not set isn't theirs to fill: it keeps its default or stays empty, and naming a hidden
 * one would reveal it.
 */
function checkRequired(defs: ObjectTypeDef, has: (f: FieldDef) => boolean, scope: AccessScope, only?: Set<Id>): void {
  const missing = defs.fields.filter((f) =>
    f.required && !f.archivedAt && f.type !== "checkbox" && fieldType(f.type).storage !== "none" &&
    !fieldReadOnly(scope, f.id) && (!only || only.has(f.id)) && !has(f));
  if (missing.length)
    throw new DomainError("required_field", `${missing.map((f) => f.name).join(", ")} ${missing.length === 1 ? "is" : "are"} required.`,
      { fields: missing.map((f) => f.key) });
}

/**
 * Uniqueness is type-wide: the index spans every board of the type, private ones included. The clash tells the
 * actor that the value exists somewhere, which is accepted; the error must never give the other record's id,
 * board, title or number.
 */
function mapWriteError(e: unknown, defs: ObjectTypeDef): never {
  if (pgCode(e) === "23505") {
    const x = e as { constraint_name?: string; cause?: { constraint_name?: string } };
    const name = x.constraint_name ?? x.cause?.constraint_name ?? "";
    const f = defs.fields.find((ff) => ff.columnName && name === `ux_${ff.columnName.slice(2)}`);
    if (f) throw new DomainError("unique_violation", `That ${f.name} is already in use.`, { field: f.key });
  }
  throw e;
}

function boardFor(scope: AccessScope, keyOrId: string): BoardRow {
  const b = readableBoardByKey(scope, keyOrId) ?? (scope.grants.has(keyOrId) ? scope.boards.get(keyOrId) : undefined);
  if (!b) throw notFound("board");
  return b;
}

/** Access view of a record as it would be with `values` (API form, by key), `boardId` and (record rules) its attributes. */
function viewOf(
  defs: ObjectTypeDef,
  rec: { id: Id; boardId: Id; clientAccountId: Id | null; archivedAt: Date | null; title?: string; number?: number; createdBy?: Id; updatedBy?: Id; createdAt?: Date; updatedAt?: Date },
  stored: Map<Id, unknown>,
): RecordAccessView {
  const values: Record<string, unknown> = {};
  for (const f of defs.fields) if (stored.has(f.id)) values[f.key] = toApi(defs, f, stored.get(f.id));
  return recordAccessView(defs, { ...rec, values });
}

const ACCOUNT_FORBIDDEN = () => new DomainError("forbidden", "Only a manager can change a record's client account.");

/** One end of a link, for the same-account rule. */
const endOf = (scope: AccessScope, r: { clientAccountId: Id | null; boardId: Id }): EdgeEnd =>
  ({ account: r.clientAccountId, reference: !!scope.boards.get(r.boardId)?.isReference });
/**
 * The same, with the board's reference flag as committed now, for the end whose flag decides an edge: the
 * scope's copy predates the client-account lock.
 */
const freshEnd = async (tx: Tx, r: { clientAccountId: Id | null; boardId: Id }): Promise<EdgeEnd> =>
  ({ account: r.clientAccountId, reference: await boardIsReference(tx, r.boardId) });
/** Writers of these fields hold the client-account lock shared. */
const anySameAccount = (fields: FieldDef[]) => fields.some((f) => f.type === "link" && !!f.options.sameAccount && !f.options.inverseOf);

async function takeAdvisory(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
export const lockHierarchy = (tx: Tx, workspaceId: Id) => takeAdvisory(tx, `work_graph:${workspaceId}:hierarchy`);
const dependencyLockKey = (workspaceId: Id, fieldId: Id) => `work_graph:${workspaceId}:dependency:${fieldId}`;
const linkLockKey = (fieldId: Id, from: Id) => `work_link:${fieldId}:${from}`;

export interface Locked {
  scope: AccessScope;
  defs: ObjectTypeDef;
  rec: LoadedRecord;
  view: RecordAccessView;
}

/**
 * Gate → (advisory locks) → row lock → read check. Unreadable → not_found. The record-card commands (comments,
 * files) write side rows under the same lock order.
 */
export async function lockForWrite(ctx: CommandContext, recordId: Id, beforeRowLock?: (defs: ObjectTypeDef, scope: AccessScope) => Promise<void>): Promise<Locked> {
  const { tx, actor } = ctx;
  const typeId = await typeOfRecord(tx, actor.principal.workspaceId, recordId);
  if (!typeId) throw notFound();
  const defs = await loadTypeDefsForWrite(tx, typeId);
  const scope = await loadAccessScope(tx, actor);
  if (beforeRowLock) {
    // Read check first (unlocked; re-checked under the row lock below), so a
    // command's own validation in beforeRowLock (an unknown field key) can
    // never tell an unreadable record from a missing one.
    if (!(await readable(tx, scope, recordId, defs))) throw notFound();
    await beforeRowLock(defs, scope);
  }
  const [rec] = await loadRecords(tx, defs, [recordId], { lock: true });
  if (!rec) throw notFound();
  const view = recordAccessView(defs, rec.row);
  if (!canReadRecord(scope, view)) throw notFound();
  return { scope, defs, rec, view };
}

/**
 * Null when the actor can't read it. `known`: the record's type's definitions, when the caller already holds
 * them. No locks, unless `share` asks for the row as it is now to stay so to commit.
 */
async function readable(tx: Tx, scope: AccessScope, id: Id, known?: ObjectTypeDef, share = false): Promise<{ defs: ObjectTypeDef; rec: LoadedRecord } | null> {
  let defs = known;
  if (!defs) {
    const typeId = await typeOfRecord(tx, scope.actor.principal.workspaceId, id);
    if (!typeId) return null;
    defs = await loadTypeDefs(tx, typeId);
  }
  const [rec] = await loadRecords(tx, defs, [id], share ? { lock: "share" } : {});
  if (!rec || !canReadRecord(scope, recordAccessView(defs, rec.row))) return null;
  return { defs, rec };
}

async function reload(tx: Tx, defs: ObjectTypeDef, id: Id): Promise<LoadedRecord> {
  const [rec] = await loadRecords(tx, defs, [id]);
  return rec!;
}

/**
 * Rules are evaluated as the System actor, so `linked … all(done)` sees every blocker, including ones the mover can't read; bindings (`me`, `my_teams`) still mean the mover. The refusal names only the stage and field, never the records that blocked it.
 * Calculated fields are the exception: the rule reads them as the MOVER sees them. One the mover can't see fails the rule with the ordinary refusal, whatever its value, so the outcome can't reveal it. One still updating is refused as such, because a move never passes or fails on a stale value and the worker needs this row. So the check runs once the write has marked the values it makes stale.
 */
async function checkEntryRules(ctx: CommandContext, defs: ObjectTypeDef, recordId: Id, changedStatus: Array<{ field: FieldDef; stageId: Id }>, created: boolean): Promise<void> {
  let systemScope: AccessScope | null = null;
  let moverScope: AccessScope | null = null;
  for (const { field, stageId } of changedStatus) {
    const stage = defs.stages.get(field.id)?.find((s) => s.id === stageId);
    if (!stage?.entryRule) continue;
    await writeHeld(ctx.tx); // in a batch: the marks this row's rule reads
    systemScope ??= await loadAccessScope(ctx.tx, systemActor(await loadSystemPrincipal(ctx.tx, defs.workspaceId)));
    moverScope ??= await loadAccessScope(ctx.tx, ctx.actor);
    const base = await compileContextFor(ctx.tx, systemScope, defs, ctx.now);
    const cc = { ...base, computedScope: moverScope, env: { ...base.env, me: ctx.actor.principal.id, myTeams: ctx.actor.teamIds } };
    const refused = () => new DomainError("stage_entry_rule", `This record can't move to "${stage.label}" yet: it doesn't meet that stage's entry rule.`, { stage: stage.key, field: field.key });
    // A rule that reads a field hidden from the mover fails with the ordinary refusal, whatever its value, so the
    // move can't be used to probe that field.
    if (fieldsReadBy(stage.entryRule, defs, cc.lookup).some((x) => fieldHidden(moverScope!, x.id))) throw refused();
    const reads = entryRuleComputedReads(stage.entryRule, defs, cc.lookup);
    if (reads.linked) throw refused(); // refused when the rule is set; fail closed for an older one
    if (reads.fields.length) {
      const [rec] = await loadRecords(ctx.tx, defs, [recordId]);
      const sets = reads.fields.map((f) => rec?.sources.get(f.id)).filter((x): x is string => !!x);
      const hidden = await hiddenSets(ctx.tx, moverScope, sets);
      if (sets.some((x) => hidden.has(x))) throw refused();
      if (!(await isSettled(ctx.tx, [recordId], { fieldIds: reads.fields.map((f) => f.id) })))
        throw new DomainError("stage_entry_rule", created
          ? `A new record can't start in "${stage.label}": its entry rule reads calculated values, which aren't worked out until the record exists. Create it in another stage, then move it.`
          : `This record can't move to "${stage.label}" yet: its calculated values are still updating. Try again in a moment.`,
          { stage: stage.key, field: field.key, reason: "values_updating" });
    }
    const cond = compileCondition(cc, stage.entryRule, "r");
    const r = await one<{ ok: boolean }>(ctx.tx, sql`SELECT ${cond} AS ok FROM ${ident(defs.tableName)} r WHERE r.id = ${recordId}`);
    if (!r?.ok) throw refused();
  }
}

function changedStatusFields(defs: ObjectTypeDef, before: Map<Id, unknown> | null, after: Map<Id, unknown>): Array<{ field: FieldDef; stageId: Id }> {
  const out: Array<{ field: FieldDef; stageId: Id }> = [];
  for (const f of defs.fields) {
    if (f.type !== "status" || !after.has(f.id)) continue;
    const v = after.get(f.id);
    if (typeof v === "string" && v !== before?.get(f.id)) out.push({ field: f, stageId: v });
  }
  return out;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Type and lag absent: finish to start, no lag. */
interface DeltaEdge { fieldId: Id; from: Id; to: Id; type?: DepType; lag?: number }
interface LinkDelta { added: DeltaEdge[]; removed: DeltaEdge[] }

/** Resolves a link target through access (`hold`: held as it is to commit, as `holdTarget` does): unreadable → not_found (no leak); readable but wrong type → link_target_invalid. */
async function resolveTarget(tx: Tx, scope: AccessScope, field: FieldDef, targetId: Id, hold = false): Promise<{ defs: ObjectTypeDef; rec: LoadedRecord }> {
  // The type the field names first: a record of another one is looked up only to say so.
  const type = !field.options.targetBoardIds && field.options.targetObjectTypeId;
  const t = (type && await readable(tx, scope, targetId, await loadTypeDefs(tx, type), hold)) || await readable(tx, scope, targetId, undefined, hold);
  if (!t) throw new DomainError("not_found", "That linked record doesn't exist or you can't see it.", { field: field.key });
  if (field.options.targetBoardIds && !field.options.targetBoardIds.includes(t.rec.row.boardId))
    throw new DomainError("link_target_invalid", `${field.name} can't link to that board.`, { field: field.key });
  if (!field.options.targetBoardIds && t.defs.id !== field.options.targetObjectTypeId)
    throw new DomainError("link_target_invalid", `${field.name} can't link to a ${t.defs.name}.`, { field: field.key });
  if (t.rec.row.archivedAt) throw new DomainError("link_target_invalid", "That record is archived.", { field: field.key });
  return t;
}

/**
 * A share lock on the target's row, so an edit of it still open commits first and one that comes later sees
 * the edge and dirties its readers itself. Refused if the target was archived meanwhile.
 */
async function holdTarget(tx: Tx, t: { defs: ObjectTypeDef; rec: LoadedRecord }, field: FieldDef): Promise<void> {
  const r = await one<{ live: boolean; board_id: Id }>(tx, sql`SELECT archived_at IS NULL AS live, board_id FROM ${ident(t.defs.tableName)} WHERE id = ${t.rec.row.id} FOR SHARE`);
  if (!r) throw new DomainError("not_found", "That linked record doesn't exist or you can't see it.", { field: field.key });
  if (field.options.targetBoardIds && !field.options.targetBoardIds.includes(r.board_id))
    throw new DomainError("link_target_invalid", "That record has moved to another board.", { field: field.key });
  if (!r.live) throw new DomainError("link_target_invalid", "That record is archived.", { field: field.key });
}

/**
 * The caller holds the field's graph lock. The refusal names the loop only when every record on it is one the
 * actor can read, so a record they can't see is never named or counted.
 */
async function assertNoDependencyCycle(tx: Tx, fieldId: Id, from: Id, to: Id, scope?: AccessScope): Promise<void> {
  const hit = await one<{ found: boolean }>(tx, sql`
    WITH RECURSIVE reach(id) AS (
      SELECT ${to}::uuid
      UNION
      SELECT l.to_record FROM record_link l JOIN reach ON l.from_record = reach.id WHERE l.field_id = ${fieldId}
    ) SELECT EXISTS (SELECT 1 FROM reach WHERE id = ${from}::uuid) AS found`);
  if (!hit?.found) return;
  const loop = scope ? await loopNames(tx, scope, fieldId, from, to) : null;
  if (!loop) throw new DomainError("cycle", "That dependency would create a loop.");
  throw new DomainError("cycle", `That dependency would create a loop: ${loop.map((n, i) => (i === 0 ? n : i === 1 ? `waits for ${n}` : `which waits for ${n}`)).join(", ")}.`, { loop });
}

/** The records of the loop from → to → … → from, by display id, or null when one of them is one the actor can't read (or it is long). */
async function loopNames(tx: Tx, scope: AccessScope, fieldId: Id, from: Id, to: Id): Promise<string[] | null> {
  // Breadth first from `to` along "waits for", one query per step, until `from` is reached.
  const parent = new Map<Id, Id | null>([[to, null]]);
  let frontier: Id[] = [to];
  for (let depth = 0; depth < 8 && frontier.length && !parent.has(from) && parent.size < 5000; depth++) {
    const next: Id[] = [];
    for (const e of await rows<{ from_record: Id; to_record: Id }>(tx, sql`
      SELECT from_record, to_record FROM record_link
      WHERE field_id = ${fieldId} AND from_record = ANY(${`{${frontier.join(",")}}`}::uuid[])`)) {
      if (parent.has(e.to_record)) continue;
      parent.set(e.to_record, e.from_record);
      next.push(e.to_record);
    }
    frontier = next;
  }
  if (!parent.has(from)) return null;
  const path: Id[] = [];
  for (let at: Id | null = from; at; at = parent.get(at) ?? null) path.unshift(at);
  if (path.length > 9) return null;
  const names: string[] = [];
  for (const id of [from, ...path]) {
    const r = await readable(tx, scope, id);
    if (!r) return null;
    names.push(r.rec.row.displayId);
  }
  return names;
}

/**
 * A one-record link field whose only link the actor can't read counts as full, but reads as a field they can't
 * change: "links to one record only" would tell them a record they can't see is linked. Raised only after the
 * new target has been resolved, so a hidden or missing target answers not_found as on an empty field.
 */
const fullForYou = (f: FieldDef) => new DomainError("forbidden", `${f.name} is read-only for you.`, { field: f.key, reason: "field_read_only" });

/**
 * Edges to records the actor can't read are left alone. The caller holds `linkLockKey(field.id, recordId)`,
 * the same lock a backlink edit takes, so a many=false field can't gain a second edge from the other side
 * meanwhile. A new record (`isNew`) needs none: nothing can link to it before it commits.
 */
async function replaceLinks(ctx: CommandContext, scope: AccessScope, recordId: Id, field: FieldDef, targets: Id[], delta: LinkDelta, from: EdgeEnd, isNew = false): Promise<Id[]> {
  const { tx } = ctx;
  const current = isNew ? [] : await rows<{ to_record: Id; dep_type: DepType; lag_days: number }>(tx, sql`
    SELECT to_record, dep_type, lag_days FROM record_link WHERE field_id = ${field.id} AND from_record = ${recordId} ORDER BY position, to_record`);
  const visible: Id[] = [];
  let hidden = 0;
  for (const c of current) {
    const target = await readable(tx, scope, c.to_record);
    if (target && (!field.options.targetBoardIds || field.options.targetBoardIds.includes(target.rec.row.boardId))) visible.push(c.to_record);
    else hidden++;
  }
  const edges: SQL[] = [];
  const want = [...new Set(targets)];
  if (field.options.many === false && want.length > 1) throw invalid(`${field.name} links to one record only.`);
  for (const id of visible) {
    if (want.includes(id)) continue;
    await tx.execute(sql`DELETE FROM record_link WHERE field_id = ${field.id} AND from_record = ${recordId} AND to_record = ${id}`);
    const old = current.find((x) => x.to_record === id)!;
    delta.removed.push({ fieldId: field.id, from: recordId, to: id, ...(field.type === "dependency" ? { type: old.dep_type, lag: old.lag_days } : {}) });
  }
  for (const [i, id] of want.entries()) {
    if (visible.includes(id)) continue;
    if (id === recordId) throw new DomainError("link_target_invalid", "A record can't link to itself.", { field: field.key });
    // Held to commit, so a batch linking many rows to one record checks it once.
    const t = await oncePerSnapshot(tx, resolveTarget, `${field.id}:${id}`, () => resolveTarget(tx, scope, field, id, true));
    // The caller holds the client-account lock shared.
    if (field.options.sameAccount) assertSameAccountEdge(field, from, await freshEnd(tx, t.rec.row));
    // After every check a readable target meets on an empty field, so only the hidden edge differs.
    if (field.options.many === false && hidden > 0) throw fullForYou(field);
    if (field.type === "dependency" && !isNew) await assertNoDependencyCycle(tx, field.id, recordId, id, scope);
    edges.push(sql`(${newId()}, ${ctx.actor.principal.workspaceId}, ${field.id}, ${recordId}, ${id}, ${visible.length + i})`);
    delta.added.push({ fieldId: field.id, from: recordId, to: id });
  }
  await writeTogether(tx, insertLinks, edges);
  return visible;
}

async function insertLinks(tx: Tx, edges: SQL[]): Promise<void> {
  for (let i = 0; i < edges.length; i += 5_000)
    await tx.execute(sql`INSERT INTO record_link (id, workspace_id, field_id, from_record, to_record, position) VALUES ${sql.join(edges.slice(i, i + 5_000), sql`, `)}`);
}

async function finish(
  ctx: CommandContext, scope: AccessScope, defs: ObjectTypeDef, kind: RecordEventKind, before: LoadedRecord | null, recordId: Id,
  fields: EventFieldChange[], delta: LinkDelta, beforeHooks?: () => Promise<void>, made?: { after: LoadedRecord; eventId: number },
): Promise<RecordRow> {
  const after = made?.after ?? await reload(ctx.tx, defs, recordId);
  const eventId = made?.eventId ?? await appendRecordEvent(ctx.tx, {
    workspaceId: after.row.workspaceId, recordId, boardId: after.row.boardId, kind, actor: ctx.actor,
    cause: ctx.cause ?? "command", causeRef: ctx.causeRef ?? null, recordVersion: after.row.version, fields,
  });
  const change: RecordChange = {
    kind, actor: ctx.actor, record: after.row, before: before?.row ?? null, eventId,
    touchedFieldIds: fields.flatMap((f) => ("fieldId" in f ? [f.fieldId] : [])), linkDelta: delta,
    cause: ctx.cause ?? "command", causeRef: ctx.causeRef ?? null, checklistItem: ctx.checklistItem,
  };
  await syncSearchDoc(ctx.tx, change); // core, not a hook: every process that writes records indexes them
  // Computed invalidation is part of the write invariant, not an optional hook: it runs in every process that
  // issues commands.
  await computedWriteHook(ctx.tx, change);
  // Stage entry rules: checked once this write has marked the calculated values it makes stale, so a rule never
  // passes or fails on one of those.
  await beforeHooks?.();
  await runWriteHooks(ctx.tx, change);
  return shown(ctx, scope, defs, after);
}

/**
 * An unreadable parent is null, and so is a computed value with a source the actor can't read. `known` is the
 * scope the command decided with.
 */
async function shown(ctx: CommandContext, known: AccessScope, defs: ObjectTypeDef, rec: LoadedRecord): Promise<RecordRow> {
  const hasComputed = defs.fields.some(isComputed);
  // A field rule hides fields on a type with no calculated field too (and a link's rule its backlink on another
  // type). Decided from the rules the command's own scope loaded, link partners included.
  const fieldRules = defs.fields.some((f) => known.rules.hidden.has(f.id));
  if (!rec.row.parentId && !hasComputed && !fieldRules) return rec.row;
  const scope = await loadAccessScope(ctx.tx, ctx.actor);
  if (hasComputed || fieldRules) await maskComputed(ctx.tx, scope, defs, [rec]);
  if (!rec.row.parentId) return rec.row;
  const [r] = await maskHiddenParents(ctx.tx, scope, [rec.row]);
  return r!;
}

/** Record rules and the write must agree on both the editor and the exact instant. */
function editStamp(ctx: CommandContext) {
  return { updatedBy: ctx.actor.principal.id, updatedAt: ctx.now ?? new Date() };
}

async function bumpVersion(ctx: CommandContext, defs: ObjectTypeDef, recordId: Id, stamp: ReturnType<typeof editStamp>, extra: SQL[] = []): Promise<void> {
  const sets = [...extra, sql`version = version + 1`, sql`updated_by = ${stamp.updatedBy}`, sql`updated_at = ${stamp.updatedAt.toISOString()}::timestamptz`];
  try {
    await ctx.tx.execute(sql`UPDATE ${ident(defs.tableName)} SET ${sql.join(sets, sql`, `)} WHERE id = ${recordId}`);
  } catch (e) {
    mapWriteError(e, defs);
  }
}

/** Takes a type's next numbers, one for each time it is named (always the same type), and answers the first. The counter's row is held to commit. */
async function takeNumbers(tx: Tx, typeIds: Id[]): Promise<number> {
  const n = typeIds.length;
  const r = await one<{ n: string }>(tx, sql`
    INSERT INTO object_type_counter (object_type_id, next_number) VALUES (${typeIds[0]!}, ${1 + n}::bigint)
    ON CONFLICT (object_type_id) DO UPDATE SET next_number = object_type_counter.next_number + ${n}::bigint
    RETURNING (next_number - ${n}::bigint)::text AS n`);
  return Number(r!.n);
}

export async function createRecord(ctx: CommandContext, input: RecordInput): Promise<RecordRow> {
  const { tx, actor } = ctx;
  const scope = await loadAccessScope(tx, actor);
  const board = boardFor(scope, input.board);
  if (board.archivedAt) throw invalid("That board is archived.");
  const defs = await loadTypeDefsForWrite(tx, board.objectTypeId);
  if (defs.archivedAt) throw invalid(`${defs.name} is archived.`);
  const title = parseTitle(input.title);
  const given = { ...(input.values ?? {}) };
  voteToggles(defs, given, null, actor);
  const parsed = parseValues(defs, given, scope);
  assertOwnVotes(defs, parsed, null, actor);
  applyDefaults(defs, parsed);
  checkRequired(defs, (f) => fieldType(f.type).storage === "link"
    ? !isEmptyValue(parsed.links.get(f.id))
    : !isEmptyValue(parsed.values.get(f.id)), scope);

  const id = newId();
  // Who may name an account is decided before the key is looked up, so a refusal never says whether it exists.
  if (input.clientAccount && !mayChangeClientAccount(scope)) throw ACCOUNT_FORBIDDEN();
  // A client's request takes its account from the portal session, through the grant authorizeClientAction made;
  // never from the input, which a client never names.
  const portalAccount = scope.portal?.write === "create" ? scope.portal.accountId : null;
  // An account, or a same-account edge, is checked under the client-account lock, against the board's reference
  // flag as committed now.
  const guarded = !!(input.clientAccount || portalAccount || board.clientAccountId || anySameAccount(defs.fields.filter((f) => parsed.links.has(f.id))));
  if (guarded) await lockClientAccounts(tx, defs.workspaceId, "shared");
  const boardClient = guarded ? await boardClientOf(tx, board.id) : null;
  board.clientAccountId = boardClient; // the scope's own copy: the access decision below reads it
  if (portalAccount && boardClient && boardClient !== portalAccount) throw notFound();
  const account = portalAccount ? (await liveClientAccount(tx, defs.workspaceId, portalAccount)).id
    : input.clientAccount ? (await liveClientAccount(tx, defs.workspaceId, input.clientAccount)).id : boardClient;
  // The client's own request is theirs to see; anything the team or an automation makes waits to be shown.
  const hidden = !!boardClient && !portalAccount;
  if (account && await boardIsReference(tx, board.id)) throw invalid("A reference board's records have no client account.", { field: "client_account" });
  // Sub-records: the parent must be readable, of an allowed type, and shallow enough.
  let parentId: Id | null = null;
  let depth = 0;
  if (input.parentId) {
    // Serialise with re-parenting, so the parent's depth can't shift under us.
    await lockHierarchy(tx, defs.workspaceId);
    const parent = await readable(tx, scope, input.parentId);
    if (!parent) throw new DomainError("not_found", "That parent record doesn't exist or you can't see it.");
    if (!defs.allowedParentTypeIds.includes(parent.defs.id)) throw invalid(`A ${defs.name} can't sit under a ${parent.defs.name}.`);
    if (parent.rec.row.depth + 1 > MAX_DEPTH) throw new DomainError("depth_exceeded", `Records can nest at most ${MAX_DEPTH + 1} levels deep.`);
    parentId = parent.rec.row.id;
    depth = parent.rec.row.depth + 1;
  }

  // Under the board's order lock, taken before any row lock, as every writer of a key does.
  await lockBoardOrder(tx, board.id);
  const rank = typeof input.place === "object" ? input.place.rank : await rankAtEdge(tx, defs, board.id, input.place ?? "bottom");
  if (!isRank(rank)) throw invalid("That isn't a place in a board's order.");

  const number = await nextInBatch(tx, takeNumbers, defs.id);

  const at = ctx.now ?? new Date();
  const view = viewOf(defs, {
    id, number, boardId: board.id, clientAccountId: account, archivedAt: null,
    title, createdBy: actor.principal.id, updatedBy: actor.principal.id, createdAt: at, updatedAt: at,
  }, parsed.values);
  assertCanWrite(scope, "create", null, view);

  const now = at.toISOString();
  const cols: Array<[SQL, SQL]> = [
    [sql`id`, sql`${id}::uuid`], [sql`workspace_id`, sql`${defs.workspaceId}::uuid`], [sql`board_id`, sql`${board.id}::uuid`],
    [sql`number`, sql`${number}`], [sql`title`, sql`${title}`], [sql`title_norm`, sql`${normaliseForIndex(title)}`],
    [sql`created_by`, sql`${actor.principal.id}::uuid`], [sql`updated_by`, sql`${actor.principal.id}::uuid`],
    [sql`created_at`, sql`${now}::timestamptz`], [sql`updated_at`, sql`${now}::timestamptz`], [sql`rank`, sql`${rank}`],
  ];
  if (account) cols.push([sql`client_account_id`, sql`${account}::uuid`]);
  for (const f of defs.fields) if (f.columnName && parsed.values.has(f.id)) cols.push(...columnInserts(f, parsed.values.get(f.id)));
  // A new record's title and each value it was made with count as changed by its creator.
  const made = new Set<string>(["title", ...[...parsed.values].filter(([, v]) => !isEmptyValue(v) && v !== false).map(([k]) => k),
    ...[...parsed.links].filter(([, t]) => t.length).map(([k]) => k)]);
  for (const f of changedByColumns(defs, made)) cols.push([ident(f.columnName!), sql`${actor.principal.id}::uuid`]);
  const fields: EventFieldChange[] = [{ attr: "title", before: null, after: title }];
  if (parentId) fields.push({ attr: "parent_id", before: null, after: parentId });
  if (account) fields.push({ attr: "client_account_id", before: null, after: account });
  if (hidden) fields.push({ attr: "client_hidden", before: false, after: true });
  for (const [fid, v] of parsed.values) if (!isEmptyValue(v) && v !== false) fields.push({ fieldId: fid, before: null, after: v });
  for (const [fid, t] of parsed.links) if (t.length) fields.push({ fieldId: fid, before: null, after: t });
  let raw: Record<string, unknown>;
  try {
    // The record, its index row and its event in one statement, answering the record as stored.
    raw = (await one<Record<string, unknown>>(tx, sql`
      WITH r_ri AS (INSERT INTO record_index (id, workspace_id, object_type_id, parent_id, depth, client_hidden)
        VALUES (${id}, ${defs.workspaceId}, ${defs.id}, ${parentId}, ${depth}, ${hidden}) RETURNING *),
      r AS (INSERT INTO ${ident(defs.tableName)} (${sql.join(cols.map((c) => c[0]), sql`, `)})
        VALUES (${sql.join(cols.map((c) => c[1]), sql`, `)}) RETURNING *),
      ${eventParts({ workspaceId: defs.workspaceId, recordId: id, boardId: board.id, kind: "created", actor, cause: ctx.cause ?? "command", causeRef: ctx.causeRef ?? null, recordVersion: 1, fields })}
      SELECT ${selectRecord(defs)}, (SELECT id::text FROM e) AS event_id FROM r, r_ri`))!;
  } catch (e) {
    mapWriteError(e, defs);
  }
  for (const f of defs.fields)
    if (fieldType(f.type).storage === "multi" && parsed.values.has(f.id)) await writeMulti(tx, id, f.id, parsed.values.get(f.id) as Id[] | null);

  const delta: LinkDelta = { added: [], removed: [] };
  for (const [fieldId, targets] of parsed.links) {
    const f = defs.fields.find((x) => x.id === fieldId)!;
    if (f.type === "dependency") await takeAdvisory(tx, dependencyLockKey(defs.workspaceId, f.id));
    await replaceLinks(ctx, scope, id, f, targets, delta, { account, reference: board.isReference }, true);
  }

  const after = hasMultiValues(defs) ? await reload(tx, defs, id) : mapRecord(defs, raw, undefined);
  return finish(ctx, scope, defs, "created", null, id, fields, delta, () => checkEntryRules(ctx, defs, id, changedStatusFields(defs, null, parsed.values), true), { after, eventId: Number(raw.event_id) });
}

export interface UpdateInput {
  recordId: Id;
  /** Refused if the record's version moved at all (the API's compare-and-set). */
  expectedVersion?: number;
  /** The version a person was looking at: refused only when somebody changed one of these same fields since. */
  seenVersion?: number;
  title?: string;
  /** Field key → API value (null clears). */
  set?: Record<string, unknown>;
  /** Field keys to clear. */
  clear?: string[];
}

/** The fields (ids and attrs) changed after version `seen`; null when the record's history doesn't account for every version since. */
export async function changedSince(tx: Tx, rec: RecordRow, seen: number): Promise<ReadonlySet<string> | null> {
  const evs = await rows<{ v: number; k: string | null }>(tx, sql`
    SELECT e.record_version AS v, COALESCE(f.field_id::text, f.attr) AS k
    FROM record_event e LEFT JOIN record_event_field f ON f.event_id = e.id
    WHERE e.record_id = ${rec.id} AND e.record_version > ${seen} AND e.kind NOT IN ('commented', 'comment_changed', 'time_logged', 'reordered')`);
  return new Set(evs.map((e) => Number(e.v))).size === rec.version - seen ? new Set(evs.flatMap((e) => (e.k ? [e.k] : []))) : null;
}

async function update(ctx: CommandContext, input: UpdateInput, action: WriteAction): Promise<RecordRow> {
  const { tx } = ctx;
  const set: Record<string, unknown> = { ...(input.set ?? {}) };
  for (const k of input.clear ?? []) set[k] = null;
  const needsDependencyLock = (defs: ObjectTypeDef) =>
    defs.fields.filter((f) => f.type === "dependency" && f.key in set);
  const linkFieldsSet = (defs: ObjectTypeDef) =>
    defs.fields.filter((f) => fieldType(f.type).storage === "link" && !f.options.inverseOf && f.key in set)
      .sort((x, y) => (x.id < y.id ? -1 : 1));
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId, async (defs) => {
    if (anySameAccount(linkFieldsSet(defs))) await lockClientAccounts(tx, defs.workspaceId, "shared");
    for (const f of needsDependencyLock(defs)) await takeAdvisory(tx, dependencyLockKey(defs.workspaceId, f.id));
    for (const f of linkFieldsSet(defs)) await takeAdvisory(tx, linkLockKey(f.id, input.recordId));
  });
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  if (input.expectedVersion !== undefined && input.expectedVersion !== rec.row.version)
    throw new DomainError("version_conflict", "Someone else changed this record. Reload it and try again.", { version: rec.row.version });

  voteToggles(defs, set, rec.stored, ctx.actor);
  const parsed = parseValues(defs, set, scope);
  // A stage move sets a status field, and only that.
  if (action === "stage") {
    const other = defs.fields.find((f) => (parsed.values.has(f.id) || parsed.links.has(f.id)) && f.type !== "status");
    if (other) throw invalid(`${other.name} isn't a status field.`, { field: other.key });
  }
  assertOwnVotes(defs, parsed, rec.stored, ctx.actor);
  checkRequired(defs, (f) => fieldType(f.type).storage === "link" ? !isEmptyValue(parsed.links.get(f.id)) : !isEmptyValue(parsed.values.get(f.id)),
    scope, new Set([...parsed.values.keys(), ...parsed.links.keys()]));
  const title = input.title !== undefined ? parseTitle(input.title) : rec.row.title;

  // Two people on one record: each other's fields are left alone, and only a field both changed is a clash.
  if (input.seenVersion !== undefined && input.seenVersion !== rec.row.version) {
    const since = await changedSince(tx, rec.row, input.seenVersion);
    const mine = [...(title !== rec.row.title ? ["title"] : []), ...parsed.links.keys(),
      ...[...parsed.values].filter(([fid, v]) => !sameValue(rec.stored.get(fid), v)).map(([fid]) => fid)];
    if (!since || mine.some((k) => since.has(k)))
      throw new DomainError("version_conflict", "Someone else changed this record. Reload it and try again.", { version: rec.row.version });
  }

  const nextStored = new Map(rec.stored);
  for (const [k, v] of parsed.values) nextStored.set(k, v);
  const stamp = editStamp(ctx);
  const after = viewOf(defs, {
    ...rec.row, archivedAt: null, title, ...stamp,
  }, nextStored);
  assertCanWrite(scope, action, view, after);
  // What the change does decides the rules it meets, whichever command carries it: a stage changed through an
  // ordinary update meets the stage rules too.
  if (action !== "stage" && changedStatusFields(defs, rec.stored, parsed.values).length) assertCanWrite(scope, "stage", view, after);

  const changes: EventFieldChange[] = [];
  const assigns: SQL[] = [];
  if (title !== rec.row.title) {
    assigns.push(sql`title = ${title}`, sql`title_norm = ${normaliseForIndex(title)}`);
    changes.push({ attr: "title", before: rec.row.title, after: title });
  }
  const changedValues = new Map<Id, unknown>();
  for (const [fid, v] of parsed.values) {
    if (sameValue(rec.stored.get(fid), v)) continue;
    const f = defs.fields.find((x) => x.id === fid)!;
    changedValues.set(fid, v);
    changes.push({ fieldId: fid, before: rec.stored.get(fid) ?? null, after: v });
    if (f.columnName) assigns.push(...columnAssignments(f, v));
    else await writeMulti(tx, rec.row.id, fid, v as Id[] | null);
  }
  const delta: LinkDelta = { added: [], removed: [] };
  for (const [fid, targets] of parsed.links) {
    const f = defs.fields.find((x) => x.id === fid)!;
    const before = delta.added.length + delta.removed.length;
    const previous = await replaceLinks(ctx, scope, rec.row.id, f, targets, delta, endOf(scope, rec.row));
    if (delta.added.length + delta.removed.length !== before)
      changes.push({ fieldId: fid, before: previous.length ? previous : null, after: targets });
  }
  // A link changed through an ordinary update meets the link rules, as linkRecords does.
  if (action !== "link" && delta.added.length + delta.removed.length) assertCanWrite(scope, "link", view, after);
  if (!changes.length) return shown(ctx, scope, defs, rec); // nothing changed: no version bump, no event

  const touched = new Set(changes.map((c) => ("fieldId" in c ? c.fieldId : c.attr)));
  for (const f of changedByColumns(defs, touched)) assigns.push(sql`${ident(f.columnName!)} = ${ctx.actor.principal.id}::uuid`);
  await bumpVersion(ctx, defs, rec.row.id, stamp, assigns);
  const onlyStatus = changes.every((c) => "fieldId" in c && defs.fields.find((f) => f.id === c.fieldId)?.type === "status");
  return finish(ctx, scope, defs, onlyStatus ? "stage_changed" : "updated", rec, rec.row.id, changes, delta,
    () => checkEntryRules(ctx, defs, rec.row.id, changedStatusFields(defs, rec.stored, changedValues), false));
}

export function updateRecord(ctx: CommandContext, input: UpdateInput): Promise<RecordRow> {
  return update(ctx, input, "update");
}

export async function moveRecordStage(ctx: CommandContext, input: { recordId: Id; statusField: string; stage: string; expectedVersion?: number; seenVersion?: number }): Promise<RecordRow> {
  return update(ctx, { recordId: input.recordId, expectedVersion: input.expectedVersion, seenVersion: input.seenVersion, set: { [input.statusField]: input.stage } }, "stage");
}

/** `move_board` is checked on the source, `create` on the destination. */
export async function moveRecordBoard(ctx: CommandContext, input: { recordId: Id; toBoard: string; expectedVersion?: number }): Promise<RecordRow> {
  const { tx } = ctx;
  // A move takes the client-account lock shared; a move in or out of a reference board changes what the
  // same-account rule reads, so exclusive. Decided from the flags as committed now, before the row lock, and
  // re-checked under it.
  const crossing = async (defs: ObjectTypeDef, fromBoard: Id | null) => {
    const r = await one<{ from_ref: boolean | null; to_ref: boolean | null }>(tx, sql`
      SELECT (SELECT b.is_reference FROM board b WHERE b.id = COALESCE(${fromBoard}::uuid, (SELECT x.board_id FROM ${ident(defs.tableName)} x WHERE x.id = ${input.recordId}))) AS from_ref,
             (SELECT b.is_reference FROM board b WHERE b.workspace_id = ${defs.workspaceId} AND (b.key = ${input.toBoard} OR b.id::text = ${input.toBoard}) LIMIT 1) AS to_ref`);
    return { cross: !!r?.from_ref !== !!r?.to_ref, toRef: !!r?.to_ref };
  };
  let exclusive = false;
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId, async (defs, scope) => {
    exclusive = (await crossing(defs, null)).cross;
    await lockClientAccounts(tx, defs.workspaceId, exclusive ? "exclusive" : "shared");
    // The destination's key is taken before the row lock, as every key writer does.
    const to = readableBoardByKey(scope, input.toBoard) ?? (scope.grants.has(input.toBoard) ? scope.boards.get(input.toBoard) : undefined);
    if (to) await lockBoardOrder(tx, to.id);
  });
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  if (input.expectedVersion !== undefined && input.expectedVersion !== rec.row.version)
    throw new DomainError("version_conflict", "Someone else changed this record. Reload it and try again.", { version: rec.row.version });
  const to = boardFor(scope, input.toBoard);
  if (to.objectTypeId !== defs.id) throw invalid(`That board holds a different type of record.`);
  if (to.archivedAt) throw invalid("That board is archived.");
  if (to.id === rec.row.boardId) return shown(ctx, scope, defs, rec);
  const stamp = editStamp(ctx);
  assertCanWrite(scope, "move_board", view, { ...view, ...stamp, boardId: to.id }, "create");
  // A reference board's records have no account, and a move in or out of one re-validates the record's
  // same-account edges.
  const now = await crossing(defs, rec.row.boardId);
  if (now.toRef && rec.row.clientAccountId)
    throw invalid("A reference board's records have no client account: clear this record's first.", { field: "client_account" });
  if (now.cross) {
    // A concurrent move changed the source board after the first look: upgrade (rare).
    if (!exclusive) await lockClientAccounts(tx, defs.workspaceId, "exclusive");
    const broken = await sameAccountViolations(tx, defs, rec.row.id, { account: rec.row.clientAccountId, boardId: to.id });
    if (broken.length) throw await sameAccountRefusal(tx, scope, broken);
  }
  // An arrival goes to the end of its new board: its old key may already be taken there.
  await lockBoardOrder(tx, to.id);
  const rank = await rankAtEdge(tx, defs, to.id, "bottom");
  await bumpVersion(ctx, defs, rec.row.id, stamp, [sql`board_id = ${to.id}::uuid`, sql`rank = ${rank}`]);
  const kept = await keepFromClient(tx, rec, to.id, rec.row.clientAccountId, rec.row.boardId);
  return finish(ctx, scope, defs, "moved_board", rec, rec.row.id, [{ attr: "board_id", before: rec.row.boardId, after: to.id }, ...kept], { added: [], removed: [] });
}

/**
 * Each edge whose other end the caller can read is listed by field and display id; the rest are only counted,
 * never named.
 */
async function sameAccountRefusal(tx: Tx, scope: AccessScope, broken: Array<{ fieldKey: string; other: Id }>): Promise<DomainError> {
  const links: Array<{ field: string; record: string }> = [];
  let hidden = 0;
  for (const b of broken) {
    const r = await readable(tx, scope, b.other);
    if (r) links.push({ field: b.fieldKey, record: r.rec.row.displayId });
    else hidden++;
  }
  return new DomainError("validation",
    "That would break same-account links: each links only records of one client account. Remove them first" +
    (links.length ? `: ${links.map((l) => `${l.record} (${l.field})`).join(", ")}` : "") + (hidden ? `, and ${hidden} you can't see` : "") + ".",
    { reason: "same_account", links, hidden });
}

/**
 * An admin or an automation, never a client; a live account, never on a reference board. A same-account edge
 * it violates blocks the change, unless `removeViolatingLinks` asks to remove the record's OWN violating edges
 * in the same command. An edge another record owns, or one the caller can't read, always blocks.
 */
export async function setRecordClientAccount(
  ctx: CommandContext, input: { recordId: Id; clientAccount: string | null; removeViolatingLinks?: boolean; expectedVersion?: number },
): Promise<RecordRow> {
  const { tx } = ctx;
  // The client-account lock, exclusive, before the row lock: no same-account edge or reference flag changes
  // while the account does.
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId, (defs) => lockClientAccounts(tx, defs.workspaceId, "exclusive"));
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  if (input.expectedVersion !== undefined && input.expectedVersion !== rec.row.version)
    throw new DomainError("version_conflict", "Someone else changed this record. Reload it and try again.", { version: rec.row.version });
  assertCanWrite(scope, "update", view, view);
  if (!mayChangeClientAccount(scope)) throw ACCOUNT_FORBIDDEN();
  const account = input.clientAccount ? (await liveClientAccount(tx, defs.workspaceId, input.clientAccount)).id : null;
  const stamp = editStamp(ctx);
  assertCanWrite(scope, "update", view, { ...view, ...stamp, clientAccountId: account });
  if (account === rec.row.clientAccountId) return shown(ctx, scope, defs, rec);
  if (account && await boardIsReference(tx, rec.row.boardId))
    throw invalid("A reference board's records have no client account.", { field: "client_account" });

  const broken = await sameAccountViolations(tx, defs, rec.row.id, { account, boardId: rec.row.boardId });
  const delta: LinkDelta = { added: [], removed: [] };
  const changes: EventFieldChange[] = [{ attr: "client_account_id", before: rec.row.clientAccountId, after: account }];
  if (broken.length) {
    const removable = input.removeViolatingLinks && broken.every((b) => b.outgoing);
    const unreadable = removable ? (await Promise.all(broken.map((b) => readable(tx, scope, b.other)))).some((r) => !r) : true;
    if (!removable || unreadable) throw await sameAccountRefusal(tx, scope, broken);
    const byField = new Map<Id, Id[]>();
    for (const b of broken) {
      await tx.execute(sql`DELETE FROM record_link WHERE field_id = ${b.fieldId} AND from_record = ${rec.row.id} AND to_record = ${b.other}`);
      delta.removed.push({ fieldId: b.fieldId, from: rec.row.id, to: b.other });
      byField.set(b.fieldId, [...(byField.get(b.fieldId) ?? []), b.other]);
    }
    for (const [fieldId, removed] of byField) changes.push({ fieldId, before: removed, after: null });
  }
  changes.push(...await keepFromClient(tx, rec, rec.row.boardId, account));
  await bumpVersion(ctx, defs, rec.row.id, stamp, [sql`client_account_id = ${account}::uuid`]);
  return finish(ctx, scope, defs, "updated", rec, rec.row.id, changes, delta);
}

/**
 * A record that arrives on a client's board starts hidden, as a new one does: whoever moved it, or the
 * automation that set its client, does not decide what a client sees. One moved between two boards of the same
 * client stays as it was.
 */
async function keepFromClient(tx: Tx, rec: LoadedRecord, boardId: Id, account: Id | null, from?: Id): Promise<EventFieldChange[]> {
  const client = account && !rec.row.clientHidden ? await boardClientOf(tx, boardId) : null;
  if (!client || (client === account && from && await boardClientOf(tx, from) === client)) return [];
  await setHidden(tx, rec.row.id, true);
  return [{ attr: "client_hidden", before: false, after: true }];
}
const setHidden = (tx: Tx, id: Id, hidden: boolean) => tx.execute(sql`UPDATE record_index SET client_hidden = ${hidden} WHERE id = ${id}`);

/** The board's portal and its rule still decide too. */
export async function showRecordToClient(ctx: CommandContext, input: { recordId: Id; shown: boolean }): Promise<RecordRow> {
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId, (defs) => lockClientAccounts(ctx.tx, defs.workspaceId, "shared"));
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  assertCanWrite(scope, "update", view, view);
  if (!mayShareWithClient(scope, rec.row.boardId)) throw new DomainError("forbidden", "Only the board's owner or a manager can decide what its client sees.");
  if (rec.row.clientHidden === !input.shown) return shown(ctx, scope, defs, rec);
  if (input.shown) {
    const client = await boardClientOf(ctx.tx, rec.row.boardId);
    if (!rec.row.clientAccountId) throw invalid("This record has no client to show it to.");
    if (client && client !== rec.row.clientAccountId) throw invalid("This record belongs to another client than its board, so neither can see it.");
  }
  await setHidden(ctx.tx, rec.row.id, !input.shown);
  await bumpVersion(ctx, defs, rec.row.id, editStamp(ctx));
  return finish(ctx, scope, defs, "updated", rec, rec.row.id, [{ attr: "client_hidden", before: input.shown, after: !input.shown }], { added: [], removed: [] });
}

/**
 * The caller holds the client-account lock exclusively and has checked the links of the whole batch
 * (lib/clients/board-client.ts). That the board's client is theirs to give was decided when the change set was
 * approved.
 */
export async function giveRecordClient(ctx: CommandContext, input: { recordId: Id; boardId: Id; accountId: Id }): Promise<void> {
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId);
  if (rec.row.archivedAt || rec.row.clientAccountId || rec.row.boardId !== input.boardId) return;
  assertCanWrite(scope, "update", view, view);
  await setHidden(ctx.tx, rec.row.id, true);
  await bumpVersion(ctx, defs, rec.row.id, editStamp(ctx), [sql`client_account_id = ${input.accountId}::uuid`]);
  await finish(ctx, scope, defs, "updated", rec, rec.row.id, [
    { attr: "client_account_id", before: null, after: input.accountId },
    ...(rec.row.clientHidden ? [] : [{ attr: "client_hidden" as const, before: false, after: true }]),
  ], { added: [], removed: [] });
}

/** The lock everything that books this person or resource takes, before any record's row lock. */
export const lockBooked = (tx: Tx, resourceId: Id) => takeAdvisory(tx, `sechura_booking:${resourceId}`);

/**
 * An archived record frees whoever and whatever is booked on it; restored, it has those bookings again. The ones the
 * archive freed carry its own time, so one somebody cancelled stays cancelled. Where the slot was taken meanwhile the
 * booking comes back non-exclusive, as an allowed overlap is stored, and every read flags it.
 */
async function archiveBookings(ctx: CommandContext, recordId: Id, archivedAt: string, archive: boolean): Promise<void> {
  await ctx.tx.execute(archive
    ? sql`UPDATE booking SET cancelled_at = ${archivedAt}::timestamptz, cancelled_by = ${ctx.actor.principal.id} WHERE record_id = ${recordId} AND cancelled_at IS NULL`
    : sql`
      UPDATE booking b SET cancelled_at = NULL, cancelled_by = NULL, exclusive = b.exclusive AND NOT EXISTS (
        SELECT 1 FROM booking o WHERE o.resource_id = b.resource_id AND o.id <> b.id AND o.cancelled_at IS NULL AND o.slot && b.slot)
      WHERE b.record_id = ${recordId} AND b.cancelled_at = ${archivedAt}::timestamptz`);
}

async function setArchived(ctx: CommandContext, recordId: Id, archive: boolean): Promise<RecordRow> {
  const { scope, defs, rec, view } = await lockForWrite(ctx, recordId, archive ? undefined : async () => {
    const booked = await rows<{ id: Id }>(ctx.tx, sql`SELECT DISTINCT resource_id AS id FROM booking WHERE record_id = ${recordId} AND cancelled_at IS NOT NULL ORDER BY 1`);
    for (const b of booked) await lockBooked(ctx.tx, b.id);
  });
  if (Boolean(rec.row.archivedAt) === archive) return shown(ctx, scope, defs, rec);
  const action: WriteAction = archive ? "archive" : "restore";
  const stamp = editStamp(ctx);
  assertCanWrite(scope, action, view, { ...view, ...stamp, archivedAt: archive ? stamp.updatedAt : null });
  const at = archive ? stamp.updatedAt.toISOString() : null;
  await bumpVersion(ctx, defs, recordId, stamp, [sql`archived_at = ${at}::timestamptz`]);
  await archiveBookings(ctx, recordId, at ?? rec.row.archivedAt!.toISOString(), archive);
  return finish(ctx, scope, defs, archive ? "archived" : "restored", rec, recordId,
    [{ attr: "archived_at", before: rec.row.archivedAt?.toISOString() ?? null, after: at }], { added: [], removed: [] });
}

export const archiveRecord = (ctx: CommandContext, input: { recordId: Id }) => setArchived(ctx, input.recordId, true);
export const restoreRecord = (ctx: CommandContext, input: { recordId: Id }) => setArchived(ctx, input.recordId, false);

/**
 * One row changes (its key), and neither the record's version nor its updated_at: its place is not its
 * content. The record it is placed beside must be one the caller can read on the same board, or the answer is
 * the not-found any unknown id gets. The neighbour on the other side is read whatever it is, only its key and
 * never returned, so a record the caller can't see stays exactly where it was. Concurrent placements take
 * turns on the board's order lock.
 */
export function placeRecord(ctx: CommandContext, input: { recordId: Id; place: Place }): Promise<RecordRow> {
  const { place } = input;
  return reorder(ctx, input.recordId, async ({ scope, defs, rec }) => {
    const { tx } = ctx;
    const board = rec.row.boardId, current = rec.row.rank!;
    if ("to" in place) {
      const edge = await edgeRank(tx, defs, board, place.to);
      if (edge === current) return null;
      return place.to === "top" ? rankBetween(null, edge) : rankBetween(edge, null);
    }
    const side = "before" in place ? "before" : "after";
    const anchorId = "before" in place ? place.before : place.after;
    if (anchorId === rec.row.id) return null;
    const anchor = await readable(tx, scope, anchorId, defs);
    if (!anchor || anchor.rec.row.boardId !== board)
      throw new DomainError("not_found", "The record to place it beside isn't on this board, or you can't see it.");
    const at = anchor.rec.row.rank!;
    const other = await neighbourRank(tx, defs, board, at, side);
    if (other === current) return null;
    return side === "before" ? rankBetween(other, at) : rankBetween(at, other);
  });
}

/**
 * Undo's way back to a place (lib/core/undo): the key an earlier placement left, when it is still
 * free on the record's board, else just before the record holding it now.
 */
export function restoreRecordRank(ctx: CommandContext, input: { recordId: Id; rank: string }): Promise<RecordRow> {
  return reorder(ctx, input.recordId, async ({ defs, rec }) => {
    if (!isRank(input.rank)) throw invalid("That isn't a place in a board's order.");
    if (input.rank === rec.row.rank) return null;
    const board = rec.row.boardId;
    const taken = await one(ctx.tx, sql`SELECT 1 FROM ${ident(defs.tableName)} WHERE board_id = ${board} AND rank = ${input.rank}`);
    if (!taken) return input.rank;
    const before = await neighbourRank(ctx.tx, defs, board, input.rank, "before");
    return before === rec.row.rank ? null : rankBetween(before, input.rank);
  });
}

/** Lock order: the board's order lock, then the row lock. Null: already there. */
async function reorder(ctx: CommandContext, recordId: Id, keyFor: (l: Locked) => Promise<string | null>): Promise<RecordRow> {
  const { tx } = ctx;
  let boardId: Id | null = null;
  const locked = await lockForWrite(ctx, recordId, async (defs) => {
    const r = await one<{ board_id: Id }>(tx, sql`SELECT board_id FROM ${ident(defs.tableName)} WHERE id = ${recordId}`);
    boardId = r?.board_id ?? null;
    if (boardId) await lockBoardOrder(tx, boardId);
  });
  const { scope, defs, rec, view } = locked;
  // Moved to another board between the look and the row lock: the order lock held is another board's.
  if (rec.row.boardId !== boardId) throw new DomainError("version_conflict", "This record moved to another board just now. Try again.");
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  assertCanWrite(scope, "update", view, view);
  const key = await keyFor(locked);
  if (key === null) return shown(ctx, scope, defs, rec);
  await tx.execute(sql`UPDATE ${ident(defs.tableName)} SET rank = ${key} WHERE id = ${rec.row.id}`);
  return finish(ctx, scope, defs, "reordered", rec, rec.row.id, [{ attr: "rank", before: rec.row.rank ?? null, after: key }], { added: [], removed: [] });
}

/**
 * Editing through a backlink field writes the ONE edge with the forward field's id: the actor needs write
 * access to the record whose field they are editing and read access to the other. The edge belongs to the
 * forward record, so a backlink edit also locks that record's row, bumps its version and writes an event on
 * it.
 */
export async function linkRecords(ctx: CommandContext, input: LinkInput): Promise<RecordRow> {
  return editLink(ctx, input, true);
}

/**
 * Lag is in working days, negative allowed. Linking an already linked pair with another type or lag is one
 * event whose link delta names the old edge removed and the new one added, so undo puts the old one back.
 */
export interface LinkInput { recordId: Id; field: string; targetId: Id; type?: DepType; lag?: number }

export async function unlinkRecords(ctx: CommandContext, input: { recordId: Id; field: string; targetId: Id }): Promise<RecordRow> {
  return editLink(ctx, input, false);
}

async function editLink(ctx: CommandContext, input: LinkInput, add: boolean): Promise<RecordRow> {
  const { tx, actor } = ctx;
  let field!: FieldDef;
  let fwdDefs: ObjectTypeDef | null = null;
  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId, async (defs, scope) => {
    field = writableField(defs, input.field, scope);
    if (fieldType(field.type).storage !== "link") throw invalid(`${field.name} isn't a link field.`);
    const inverse = field.options.inverseOf;
    const edgeField = inverse ?? field.id;
    const from = inverse ? input.targetId : input.recordId;
    // The forward type's gate, before any advisory or row lock (lock order).
    if (inverse) fwdDefs = await loadTypeDefsForWrite(tx, field.options.targetObjectTypeId!);
    // A same-account edge is checked under the client-account lock (shared).
    if (add && anySameAccount([inverse ? (fwdDefs as ObjectTypeDef | null)?.fields.find((f) => f.id === inverse) ?? field : field]))
      await lockClientAccounts(tx, actor.principal.workspaceId, "shared");
    if (field.type === "dependency") await takeAdvisory(tx, dependencyLockKey(actor.principal.workspaceId, field.id));
    await takeAdvisory(tx, linkLockKey(edgeField, from));
  });
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  const stamp = editStamp(ctx);
  assertCanWrite(scope, "link", view, { ...view, ...stamp });
  if (input.targetId === input.recordId) throw new DomainError("link_target_invalid", "A record can't link to itself.");
  // Resolve the other end through access BEFORE revealing anything about it.
  const other = await resolveTarget(tx, scope, field, input.targetId);

  const inverse = field.options.inverseOf;
  const edgeField = inverse ?? field.id;
  const from = inverse ? input.targetId : input.recordId;
  const to = inverse ? input.recordId : input.targetId;
  const delta: LinkDelta = { added: [], removed: [] };
  const exists = await one<{ id: Id; dep_type: DepType; lag_days: number }>(tx, sql`
    SELECT id, dep_type, lag_days FROM record_link WHERE field_id = ${edgeField} AND from_record = ${from} AND to_record = ${to}`);
  const fromDefs = fwdDefs as ObjectTypeDef | null; // assigned inside the callback above
  const [fromRec] = inverse && fromDefs ? await loadRecords(tx, fromDefs, [from], { lock: true }) : [];

  if (fromRec?.row.archivedAt) throw new DomainError("link_target_invalid", "That record is archived.", { field: field.key });
  const forward = inverse ? fromDefs?.fields.find((f) => f.id === inverse) : field;
  const typed = input.type !== undefined || input.lag !== undefined;
  if (add && typed) {
    if (forward?.type !== "dependency") throw invalid("Only a dependency has a type and a lag.", { field: field.key });
    if (input.type !== undefined && !isDepType(input.type)) throw invalid("A dependency is finish to start (fs), start to start (ss), finish to finish (ff) or start to finish (sf).", { field: field.key });
    if (input.lag !== undefined && (!Number.isInteger(input.lag) || Math.abs(input.lag) > LAG_MAX)) throw invalid(`A lag is a whole number of working days, at most ${LAG_MAX} either way.`, { field: field.key });
  }
  if (add && exists) {
    if (!typed) return shown(ctx, scope, defs, rec);
    const cur = exists;
    const type = input.type ?? cur.dep_type, lag = input.lag ?? cur.lag_days;
    if (type === cur.dep_type && lag === cur.lag_days) return shown(ctx, scope, defs, rec);
    await tx.execute(sql`UPDATE record_link SET dep_type = ${type}, lag_days = ${lag} WHERE id = ${exists.id}`);
    delta.removed.push({ fieldId: edgeField, from, to, type: cur.dep_type, lag: cur.lag_days });
    delta.added.push({ fieldId: edgeField, from, to, type, lag });
  } else if (add) {
    if (!inverse) await holdTarget(tx, other, field);
    if (field.type === "dependency" || forward?.type === "dependency") await assertNoDependencyCycle(tx, edgeField, from, to, scope);
    // The forward field's same-account rule, whichever side is being edited.
    if (forward?.options.sameAccount) {
      const [fromEnd, toEnd] = inverse ? [other.rec.row, rec.row] : [rec.row, other.rec.row];
      assertSameAccountEdge(forward, endOf(scope, fromEnd), await freshEnd(tx, toEnd));
    }
    if (forward?.options.many === false) {
      const other = await one<{ to_record: Id; dep_type: DepType; lag_days: number }>(tx, sql`SELECT to_record, dep_type, lag_days FROM record_link WHERE field_id = ${edgeField} AND from_record = ${from} LIMIT 1`);
      // An edge the actor can't read is never replaced or named in the hook delta; it counts, so the field is full,
      // and the refusal doesn't say why. One they can read is named.
      const seen = other ? !!(await readable(tx, scope, other.to_record)) : false;
      if (other && !seen) throw fullForYou(forward!);
      if (other && inverse) throw invalid("That record already links to another one through this field.");
      if (other) {
        await tx.execute(sql`DELETE FROM record_link WHERE field_id = ${edgeField} AND from_record = ${from} AND to_record = ${other.to_record}`);
        delta.removed.push({ fieldId: edgeField, from, to: other.to_record, ...(forward.type === "dependency" ? { type: other.dep_type, lag: other.lag_days } : {}) });
      }
    }
    const pos = await one<{ p: number }>(tx, sql`SELECT COALESCE(max(position) + 1, 0)::int AS p FROM record_link WHERE field_id = ${edgeField} AND from_record = ${from}`);
    const type = input.type ?? "fs", lag = input.lag ?? 0;
    await tx.execute(sql`
      INSERT INTO record_link (id, workspace_id, field_id, from_record, to_record, position, dep_type, lag_days)
      VALUES (${newId()}, ${actor.principal.workspaceId}, ${edgeField}, ${from}, ${to}, ${pos!.p}, ${type}, ${lag})`);
    delta.added.push({ fieldId: edgeField, from, to, ...(typed ? { type, lag } : {}) });
  } else {
    if (!exists) return shown(ctx, scope, defs, rec);
    // Both ends hold the forward link lock. A required field must retain another edge.
    if (forward?.required) {
      const remaining = await one(tx, sql`SELECT 1 FROM record_link
        WHERE field_id = ${edgeField} AND from_record = ${from} AND id <> ${exists.id} LIMIT 1`);
      checkRequired(fromDefs ?? defs, () => !!remaining, scope, new Set([edgeField]));
    }
    await tx.execute(sql`DELETE FROM record_link WHERE id = ${exists.id}`);
    // A dependency's type and lag go with it, so an undo puts back the same edge.
    delta.removed.push({ fieldId: edgeField, from, to, ...(forward?.type === "dependency" ? { type: exists.dep_type, lag: exists.lag_days } : {}) });
  }
  // A link edit on either side counts for the "changed by" columns watching its field.
  const byOn = (d: ObjectTypeDef, fid: Id) => changedByColumns(d, new Set([fid])).map((f) => sql`${ident(f.columnName!)} = ${actor.principal.id}::uuid`);
  if (fromRec && fromDefs) {
    await bumpVersion(ctx, fromDefs, from, stamp, byOn(fromDefs, edgeField));
    await finish(ctx, scope, fromDefs, add ? "linked" : "unlinked", fromRec, from,
      [{ fieldId: edgeField, before: add ? null : to, after: add ? to : null }], delta);
  }
  await bumpVersion(ctx, defs, input.recordId, stamp, byOn(defs, field.id));
  return finish(ctx, scope, defs, add ? "linked" : "unlinked", rec, input.recordId,
    [{ fieldId: field.id, before: add ? delta.removed[0]?.to ?? null : input.targetId, after: add ? input.targetId : null }], delta);
}
