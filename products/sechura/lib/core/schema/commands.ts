import { sql } from "drizzle-orm";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { loadAccessScope } from "@/lib/access/boards";
import { isSystem, type Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability, requireUiApproval, requireUiRecentAuth } from "@/lib/access/capabilities";
import { newId, isUuid } from "@/lib/ids";
import { one, rows, type Tx } from "@/lib/db/tx";
import { recordSecurityEvent } from "@/lib/audit/security";
import { addFieldColumn, bumpSchemaGeneration, createTypeTable, tableNameFor, takeTypeGateExclusive } from "../ddl/manager";
import { tellAddedToBoard } from "../card/notify";
import { boardRowFrom, invalidateTypeDefs, loadTypeDefs } from "../defs";
import { DomainError, notFound } from "../errors";
import { isChipColour } from "../fields/colours";
import { fieldType, isComputedType, isFieldType, patternProblem, validateFieldOptions } from "../fields/registry";
import {
  activateComputedField, assertEntryRuleReadsOwnComputed, assertNoComputedReaders, keepPriorSourceTypes, resolveComputedOptions, takeSourceGates,
} from "../computed/define";
import { loadGraph } from "../computed/graph";
import { resolveAiColumnOptions } from "@/lib/ai/columns/define";
import { validateCondition } from "../query/compile";
import type { Condition } from "../query/ast";
import { VIEW_ATTR_COLUMNS } from "../views/types";
import type {
  BoardRow, EditPreset, FieldDef, FieldTypeKey, FieldValidation, Id, ObjectTypeDef, StageCategory, StageDef, Visibility,
} from "../types";

/**
 * The primitive APPLIERS; change sets call them inside the apply transaction. Every command takes the
 * workspace config lock (`FOR NO KEY UPDATE`, never FOR UPDATE, which conflicts with every workspace_id FK
 * check) and bumps `config_revision`. One that changes a type's table also takes its EXCLUSIVE gate before
 * any DDL and bumps `schema_generation`. Lock order: workspace, type gate(s), rows.
 */

const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;
const invalid = (m: string, d?: Record<string, unknown>) => new DomainError("validation", m, d);
const ATTR_WORDS: Record<(typeof VIEW_ATTR_COLUMNS)[number], string> = {
  number: "ID", title: "title", created_at: "creation time", updated_at: "last update", client_account: "client account",
  created_by: "creator", updated_by: "last editor",
};
const EDIT_PRESETS: EditPreset[] = ["edit_all", "edit_content", "edit_assigned", "view_comment"];
const CATEGORIES: StageCategory[] = ["open", "waiting", "done", "cancelled"];

/** May be `tpl.<namespace>.<key>`, a template install's. */
function requireKey(key: unknown, what: string, re: RegExp = KEY_RE): string {
  if (typeof key !== "string" || !re.test(key)) throw invalid(`${what} key must start with a letter and use a–z, 0–9 and _.`);
  return key;
}
function requireName(name: unknown, what: string): string {
  if (typeof name !== "string" || !name.trim() || name.trim().length > 200) throw invalid(`${what} needs a name (up to 200 characters).`);
  return name.trim();
}

/**
 * The System actor, or an active admin in the app with a recent sign-in. Machine channels never apply
 * schema directly: their changes become proposals.
 */
function requireSchemaAdmin(actor: Actor): void {
  if (isSystem(actor)) return;
  requireUiApproval(actor);
  requireCapability(actor, "config.approve");
}

async function lockWorkspace(tx: Tx, workspaceId: Id): Promise<void> {
  if (!(await one(tx, sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${workspaceId} RETURNING id`))) throw notFound("workspace");
}

/** Said the same whoever holds it: the board or type may be one the asker can't see. */
const nameTaken = (name: string, key: string) => invalid(`The name "${name}" can't be used: its key, "${key}", is taken or was used before. Choose another name.`);

export async function createObjectType(
  tx: Tx, actor: Actor,
  input: { key: string; name: string; numberPrefix: string; allowedParentTypeIds?: Id[] },
): Promise<ObjectTypeDef> {
  requireSchemaAdmin(actor);
  const ws = actor.principal.workspaceId;
  const key = requireKey(input.key, "An object type", ENTITY_KEY_RE);
  const name = requireName(input.name, "An object type");
  if (!/^[A-Z][A-Z0-9]{0,7}$/.test(input.numberPrefix)) throw invalid("The number prefix must be 1–8 capital letters or digits, starting with a letter.");
  const parents = input.allowedParentTypeIds ?? [];
  await lockWorkspace(tx, ws);
  if (await one(tx, sql`SELECT 1 FROM object_type WHERE workspace_id = ${ws} AND key = ${key}`)) throw nameTaken(name, key);
  for (const p of parents) if (!isUuid(p) || !(await one(tx, sql`SELECT 1 FROM object_type WHERE id = ${p} AND workspace_id = ${ws}`))) throw invalid("An allowed parent type doesn't exist.");
  const id = newId();
  const table = tableNameFor(id);
  await tx.execute(sql`
    INSERT INTO object_type (id, workspace_id, key, name, number_prefix, allowed_parent_type_ids, table_name)
    VALUES (${id}, ${ws}, ${key}, ${name}, ${input.numberPrefix},
            ARRAY[${sql.join(parents.map((p) => sql`${p}`), sql`, `)}]::uuid[], ${table})`);
  await tx.execute(sql`INSERT INTO object_type_counter (object_type_id) VALUES (${id})`);
  await takeTypeGateExclusive(tx, id);
  await createTypeTable(tx, id);
  return loadTypeDefs(tx, id);
}

/** A type may list itself. */
export async function setAllowedParents(tx: Tx, actor: Actor, input: { objectTypeId: Id; allowedParentTypeIds: Id[] }): Promise<void> {
  requireSchemaAdmin(actor);
  await lockWorkspace(tx, actor.principal.workspaceId);
  await takeTypeGateExclusive(tx, input.objectTypeId);
  await tx.execute(sql`
    UPDATE object_type SET allowed_parent_type_ids = ARRAY[${sql.join(input.allowedParentTypeIds.map((p) => sql`${p}`), sql`, `)}]::uuid[]
    WHERE id = ${input.objectTypeId} AND workspace_id = ${actor.principal.workspaceId}`);
  await bumpSchemaGeneration(tx, input.objectTypeId);
  invalidateTypeDefs(input.objectTypeId);
}

export interface FieldInput {
  objectTypeId: Id;
  key: string;
  name: string;
  type: FieldTypeKey;
  options?: unknown;
  required?: boolean;
  isUnique?: boolean;
  defaultValue?: unknown;
  validation?: FieldValidation | null;
  locked?: boolean;
  position?: number;
}

/** As ids: the title, or a live field a person writes (not a calculated one, nor another "changed by"). */
export function resolveWatch(defs: ObjectTypeDef, refs: readonly string[]): Array<Id | "title"> {
  const out: Array<Id | "title"> = [];
  for (const r of refs) {
    if (r === "title") { out.push("title"); continue; }
    const f = defs.fields.find((x) => (x.id === r || x.key === r) && !x.archivedAt);
    if (!f || isComputedType(f.type) || f.type === "changed_by" || fieldType(f.type).storage === "none")
      throw invalid(`"${r}" isn't a column of ${defs.name} that a "changed by" column can watch.`, { field: "watch" });
    if (!out.includes(f.id)) out.push(f.id);
  }
  if (!out.length) throw invalid("A \"changed by\" column watches at least one column.", { field: "watch" });
  return out;
}

export async function addField(tx: Tx, actor: Actor, input: FieldInput): Promise<FieldDef> {
  requireSchemaAdmin(actor);
  const ws = actor.principal.workspaceId;
  const key = requireKey(input.key, "A field");
  // A view's columns name the record's own attributes by these keys, and an attribute wins, so a field keyed
  // like one would never show.
  if ((VIEW_ATTR_COLUMNS as readonly string[]).includes(key)) {
    const message = `A field can't take the key "${key}": every view reads it as the record's own ${ATTR_WORDS[key as keyof typeof ATTR_WORDS]}. Use another key, such as "${key}_field".`;
    throw invalid(message, { issues: [{ path: ["key"], code: "reserved_key", message }] });
  }
  const name = requireName(input.name, "A field");
  if (!isFieldType(input.type)) throw invalid(`"${String(input.type)}" isn't a field type.`);
  const spec = fieldType(input.type);
  const computed = isComputedType(input.type);
  if (input.isUnique && (computed || spec.storage !== "column" || spec.kind === "bool" || spec.kind === "json"))
    throw invalid(`A ${input.type} field can't be unique.`);
  if (computed && (input.required || (input.defaultValue !== undefined && input.defaultValue !== null)))
    throw invalid(`A ${input.type} field is calculated: it can't be required or have a default.`);
  if (input.type === "vote" && (input.required || input.isUnique || input.defaultValue != null))
    throw invalid("A vote belongs to the person who cast it. It can't be required, unique or have a default.");
  if (input.type === "changed_by" && (input.required || input.isUnique || (input.defaultValue !== undefined && input.defaultValue !== null)))
    throw invalid("A \"changed by\" column is filled in as its columns change: it can't be required, unique or have a default.");
  const opts = computed ? { ok: true as const, value: {} } : validateFieldOptions(input.type, input.options, newId);
  if (!opts.ok) throw invalid(opts.message);
  // On, unless made with it off.
  if ((input.type === "person" || input.type === "people") && opts.value.notifyOnAssign === undefined) opts.value.notifyOnAssign = true;
  const badPattern = patternProblem(input.validation);
  if (badPattern) throw invalid(badPattern);

  await lockWorkspace(tx, ws);
  await takeTypeGateExclusive(tx, input.objectTypeId);
  const defs = await loadTypeDefs(tx, input.objectTypeId);
  if (defs.workspaceId !== ws) throw notFound("object type");
  if (defs.fields.some((f) => f.key === key)) throw invalid(`${defs.name} already has a field "${key}".`);
  // Resolved against the live definitions. An AI column reads only its own record's fields.
  if (input.type === "ai") opts.value = resolveAiColumnOptions(defs, input.options, newId);
  else if (input.type === "changed_by") opts.value.watch = resolveWatch(defs, opts.value.watch ?? []);
  else if (computed) {
    opts.value = await resolveComputedOptions(tx, defs, input.type, key, input.options);
    await takeSourceGates(tx, defs, opts.value); // Before the DDL: drain writers on the types it reads
  }

  if (opts.value.targetBoardIds) {
    const scope = await loadAccessScope(tx, actor);
    for (const id of opts.value.targetBoardIds) {
      const board = scope.boards.get(id);
      if (!board || board.archivedAt || (!isSystem(actor) && !scope.grants.has(id))) throw notFound("board");
    }
  } else if (spec.storage === "link") {
    const target = opts.value.targetObjectTypeId!;
    const targetDefs = await loadTypeDefs(tx, target);
    if (targetDefs.workspaceId !== ws) throw invalid("That link target doesn't exist.");
    if (input.type === "dependency" && target !== defs.id) throw invalid("A dependency links records of the same type.");
    if (opts.value.inverseOf) {
      // No rows of its own: it must mirror a forward link pointing HERE.
      const fwd = targetDefs.fields.find((f) => f.id === opts.value.inverseOf);
      if (!fwd || fwd.type !== "link" || fwd.options.inverseOf || fwd.options.targetObjectTypeId !== defs.id)
        throw invalid("A backlink must mirror a link field on its target type that points back here.");
    }
  }

  const probe: FieldDef = {
    id: newId(), objectTypeId: defs.id, key, name, type: input.type, options: opts.value,
    required: input.required ?? false, isUnique: input.isUnique ?? false, defaultValue: null,
    validation: input.validation ?? null, locked: input.locked ?? false,
    position: input.position ?? (defs.fields.reduce((m, f) => Math.max(m, f.position), 0) + 1),
    columnName: null, conversionId: null, archivedAt: null,
  };
  if (input.defaultValue !== undefined && input.defaultValue !== null) {
    if (input.type === "status") throw invalid("Set a status field's default by stage, after adding its stages.");
    const r = spec.parse(input.defaultValue, probe, {});
    if (!r.ok) throw invalid(`Default: ${r.message}`);
    probe.defaultValue = r.value;
  }

  const col = await addFieldColumn(tx, defs.tableName, probe);
  await tx.execute(sql`
    INSERT INTO field (id, workspace_id, object_type_id, key, name, type, options, required, is_unique,
                       default_value, validation, locked, position, column_name)
    VALUES (${probe.id}, ${ws}, ${defs.id}, ${key}, ${name}, ${input.type}, ${JSON.stringify(probe.options)}::jsonb,
            ${probe.required}, ${probe.isUnique},
            ${probe.defaultValue === null ? null : JSON.stringify(probe.defaultValue)}::jsonb,
            ${probe.validation ? JSON.stringify(probe.validation) : null}::jsonb, ${probe.locked}, ${probe.position}, ${col})`);
  await bumpSchemaGeneration(tx, defs.id);
  invalidateTypeDefs(defs.id);
  // Only new and changed records are computed; the existing ones once a person has seen how many there are
  // and said so. The graph is still rebuilt.
  if (input.type === "ai") await loadGraph(tx, ws);
  else if (computed) await activateComputedField(tx, defs, probe.id);
  return { ...probe, columnName: col };
}

/**
 * The result type must stay the same (it is the column's type). An edit that would close a loop is
 * refused.
 */
export async function setFormula(tx: Tx, actor: Actor, input: { fieldId: Id; formula: string }): Promise<void> {
  requireSchemaAdmin(actor);
  const row = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM field WHERE id = ${input.fieldId} AND workspace_id = ${actor.principal.workspaceId} AND dropped_at IS NULL`);
  if (!row) throw notFound("field");
  await lockWorkspace(tx, actor.principal.workspaceId);
  await takeTypeGateExclusive(tx, row.object_type_id);
  const defs = await loadTypeDefs(tx, row.object_type_id);
  const f = defs.fields.find((x) => x.id === input.fieldId)!;
  if (f.type !== "formula") throw invalid(`${f.name} isn't a formula.`);
  const next = await resolveComputedOptions(tx, defs, "formula", f.key, { formula: input.formula, decimals: f.options.decimals });
  if (next.resultType !== f.options.resultType)
    throw invalid(`That formula gives a ${next.resultType}, but ${f.name} holds a ${f.options.resultType}. Add a new field instead.`);
  // The column's display is kept, inferred or not.
  delete next.currency;
  delete next.unit;
  if (f.options.currency) next.currency = f.options.currency;
  if (f.options.unit) next.unit = f.options.unit;
  const before = await loadGraph(tx, actor.principal.workspaceId, { fresh: true });
  await tx.execute(sql`UPDATE field SET options = ${JSON.stringify(next)}::jsonb WHERE id = ${f.id}`);
  // Stored values still come from the old formula until recalculated: operands keep checking its sources.
  await keepPriorSourceTypes(tx, actor.principal.workspaceId, before);
  await bumpSchemaGeneration(tx, defs.id);
  invalidateTypeDefs(defs.id);
  await activateComputedField(tx, defs, f.id);
}

/** Soft: the column and its values stay. */
export async function setFieldArchived(tx: Tx, actor: Actor, input: { fieldId: Id; archived: boolean }): Promise<void> {
  requireSchemaAdmin(actor);
  const f = await one<{ object_type_id: Id; name: string; type: FieldTypeKey }>(tx, sql`SELECT object_type_id, name, type FROM field WHERE id = ${input.fieldId} AND workspace_id = ${actor.principal.workspaceId} AND dropped_at IS NULL`);
  if (!f) throw notFound("field");
  await lockWorkspace(tx, actor.principal.workspaceId);
  if (input.archived) await assertNoComputedReaders(tx, actor.principal.workspaceId, { id: input.fieldId, name: f.name }, "archived");
  await takeTypeGateExclusive(tx, f.object_type_id);
  if (!input.archived && isComputedType(f.type)) {
    const d = await loadTypeDefs(tx, f.object_type_id);
    await takeSourceGates(tx, d, d.fields.find((x) => x.id === input.fieldId)!.options);
  }
  await tx.execute(sql`UPDATE field SET archived_at = ${input.archived ? sql`now()` : sql`NULL`} WHERE id = ${input.fieldId}`);
  await bumpSchemaGeneration(tx, f.object_type_id);
  invalidateTypeDefs(f.object_type_id);
  // A restored computed field missed every change while archived: recalculate it. An AI column's values
  // never recompute all at once.
  if (!input.archived && isComputedType(f.type) && f.type !== "ai") await activateComputedField(tx, await loadTypeDefs(tx, f.object_type_id), input.fieldId);
}

async function linkTargets(tx: Tx, defs: ObjectTypeDef): Promise<(id: Id) => ObjectTypeDef | undefined> {
  const targets = new Map<Id, ObjectTypeDef>();
  for (const f of defs.fields) if (f.options.targetObjectTypeId) targets.set(f.options.targetObjectTypeId, await loadTypeDefs(tx, f.options.targetObjectTypeId));
  return (id) => targets.get(id);
}

export async function addStage(
  tx: Tx, actor: Actor,
  input: { fieldId: Id; key: string; label: string; colour?: string; category: StageCategory; position?: number; entryRule?: Condition | null },
): Promise<StageDef> {
  requireSchemaAdmin(actor);
  const key = requireKey(input.key, "A stage");
  const label = requireName(input.label, "A stage");
  const colour = input.colour ?? "grey";
  if (!isChipColour(colour)) throw invalid(`"${colour}" isn't a palette colour.`);
  if (!CATEGORIES.includes(input.category)) throw invalid("A stage's category is open, waiting, done or cancelled.");
  const f = await one<{ object_type_id: Id; type: string }>(tx, sql`SELECT object_type_id, type FROM field WHERE id = ${input.fieldId} AND workspace_id = ${actor.principal.workspaceId} AND dropped_at IS NULL`);
  if (!f || f.type !== "status") throw invalid("Stages belong to a status field.");
  await lockWorkspace(tx, actor.principal.workspaceId);
  await takeTypeGateExclusive(tx, f.object_type_id);
  const defs = await loadTypeDefs(tx, f.object_type_id);
  const existing = defs.stages.get(input.fieldId) ?? [];
  if (existing.some((s) => s.key === key)) throw invalid(`That field already has a stage "${key}".`);
  const lookup = await linkTargets(tx, defs);
  const entryRule = input.entryRule ? validateCondition(input.entryRule, defs, "state", lookup) : null;
  if (entryRule) assertEntryRuleReadsOwnComputed(entryRule, defs, lookup);
  const id = newId();
  const position = input.position ?? existing.reduce((m, s) => Math.max(m, s.position), 0) + 1;
  await tx.execute(sql`
    INSERT INTO stage (id, workspace_id, field_id, key, label, colour, position, category, entry_rule)
    VALUES (${id}, ${actor.principal.workspaceId}, ${input.fieldId}, ${key}, ${label}, ${colour}, ${position}, ${input.category},
            ${entryRule ? JSON.stringify(entryRule) : null}::jsonb)`);
  await bumpSchemaGeneration(tx, f.object_type_id);
  invalidateTypeDefs(f.object_type_id);
  return { id, fieldId: input.fieldId, key, label, colour, position, category: input.category, entryRule, archivedAt: null };
}

export async function setStageEntryRule(tx: Tx, actor: Actor, input: { stageId: Id; entryRule: Condition | null }): Promise<void> {
  requireSchemaAdmin(actor);
  const s = await one<{ object_type_id: Id }>(tx, sql`
    SELECT f.object_type_id FROM stage s JOIN field f ON f.id = s.field_id WHERE s.id = ${input.stageId} AND s.workspace_id = ${actor.principal.workspaceId}`);
  if (!s) throw notFound("stage");
  await lockWorkspace(tx, actor.principal.workspaceId);
  await takeTypeGateExclusive(tx, s.object_type_id);
  const defs = await loadTypeDefs(tx, s.object_type_id);
  const lookup = await linkTargets(tx, defs);
  const rule = input.entryRule ? validateCondition(input.entryRule, defs, "state", lookup) : null;
  if (rule) assertEntryRuleReadsOwnComputed(rule, defs, lookup);
  await tx.execute(sql`UPDATE stage SET entry_rule = ${rule ? JSON.stringify(rule) : null}::jsonb WHERE id = ${input.stageId}`);
  await bumpSchemaGeneration(tx, s.object_type_id);
  invalidateTypeDefs(s.object_type_id);
}

export async function createBoard(
  tx: Tx, actor: Actor,
  input: { key: string; name: string; objectTypeId: Id; visibility: Visibility; editPreset: EditPreset; ownerId?: Id },
): Promise<BoardRow> {
  if (!isSystem(actor)) requireCapability(actor, "boards.create");
  const ws = actor.principal.workspaceId;
  const key = requireKey(input.key, "A board", ENTITY_KEY_RE);
  const name = requireName(input.name, "A board");
  if (!["org", "admins", "private"].includes(input.visibility)) throw invalid("Visibility is org, admins or private.");
  if (!EDIT_PRESETS.includes(input.editPreset)) throw invalid("That edit preset doesn't exist.");
  const ownerId = input.ownerId ?? actor.principal.id;
  const owner = await one<{ kind: string }>(tx, sql`SELECT kind FROM principal WHERE id = ${ownerId} AND workspace_id = ${ws} AND deactivated_at IS NULL`);
  if (!owner || (owner.kind !== "member")) throw invalid("A board's owner must be a member of the organisation.");
  if (ownerId !== actor.principal.id && !isSystem(actor)) requireCapability(actor, "config.approve");
  await lockWorkspace(tx, ws);
  if (await one(tx, sql`SELECT 1 FROM board WHERE workspace_id = ${ws} AND key = ${key}`)) throw nameTaken(name, key);
  if (!(await one(tx, sql`SELECT 1 FROM object_type WHERE id = ${input.objectTypeId} AND workspace_id = ${ws} AND archived_at IS NULL`))) throw notFound("object type");
  const id = newId();
  const row = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO board (id, workspace_id, object_type_id, key, name, owner_id, visibility, edit_preset)
    VALUES (${id}, ${ws}, ${input.objectTypeId}, ${key}, ${name}, ${ownerId}, ${input.visibility}, ${input.editPreset})
    RETURNING *`);
  return boardRowFrom(row!);
}

/**
 * The board's owner, as a live principal, in the app with a recent sign-in, never a machine channel.
 * Checked before the board is looked up, so the refusal says nothing about it.
 */
async function ownedBoard(tx: Tx, actor: Actor, boardId: Id): Promise<BoardRow> {
  if (!isSystem(actor)) {
    requireUiRecentAuth(actor);
    if (capabilitiesOf(actor).size === 0) throw new DomainError("forbidden", "You don't have permission to do that.");
  }
  const b = await one<Record<string, unknown>>(tx, sql`SELECT * FROM board WHERE id = ${boardId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!b) throw notFound("board");
  const board = boardRowFrom(b);
  // The OWNER governs membership and visibility, not admins.
  if (!isSystem(actor) && board.ownerId !== actor.principal.id) {
    // Don't reveal a private board to a non-member.
    if (board.visibility === "private") throw notFound("board");
    throw new DomainError("forbidden", "Only the board's owner can change who has access to it.");
  }
  return board;
}

/** False: they were on the board already, with this or another preset. */
export async function setBoardMember(tx: Tx, actor: Actor, input: { boardId: Id; principalId: Id; preset: EditPreset }): Promise<boolean> {
  if (!EDIT_PRESETS.includes(input.preset)) throw invalid("That edit preset doesn't exist.");
  await lockWorkspace(tx, actor.principal.workspaceId);
  const board = await ownedBoard(tx, actor, input.boardId);
  const p = await one<{ kind: string }>(tx, sql`SELECT kind FROM principal WHERE id = ${input.principalId} AND workspace_id = ${board.workspaceId}`);
  if (!p || p.kind === "client" || p.kind === "automation") throw invalid("Only members, guests and agents can be added to a board.");
  const r = await one<{ added: boolean }>(tx, sql`
    INSERT INTO board_member (board_id, principal_id, preset, added_by) VALUES (${board.id}, ${input.principalId}, ${input.preset}, ${actor.principal.id})
    ON CONFLICT (board_id, principal_id) DO UPDATE SET preset = EXCLUDED.preset RETURNING (xmax = 0) AS added`);
  return !!r?.added;
}

export async function removeBoardMember(tx: Tx, actor: Actor, input: { boardId: Id; principalId: Id }): Promise<void> {
  await lockWorkspace(tx, actor.principal.workspaceId);
  const board = await ownedBoard(tx, actor, input.boardId);
  await tx.execute(sql`DELETE FROM board_member WHERE board_id = ${board.id} AND principal_id = ${input.principalId}`);
}

export async function setBoardVisibility(tx: Tx, actor: Actor, input: { boardId: Id; visibility: Visibility; editPreset?: EditPreset }): Promise<void> {
  if (!["org", "admins", "private"].includes(input.visibility)) throw invalid("Visibility is org, admins or private.");
  if (input.editPreset && !EDIT_PRESETS.includes(input.editPreset)) throw invalid("That edit preset doesn't exist.");
  await lockWorkspace(tx, actor.principal.workspaceId);
  const board = await ownedBoard(tx, actor, input.boardId);
  await tx.execute(sql`UPDATE board SET visibility = ${input.visibility}, edit_preset = ${input.editPreset ?? board.editPreset} WHERE id = ${board.id}`);
}

/** For a manager, in the app. A private board gives its name and nothing else. */
export async function boardsWithoutOwner(tx: Tx, actor: Actor): Promise<Array<{ id: Id; name: string }>> {
  if (actor.channel !== "ui" || !isManager(actor)) return [];
  return rows(tx, sql`
    SELECT b.id, b.name FROM board b JOIN principal o ON o.id = b.owner_id
    WHERE b.workspace_id = ${actor.principal.workspaceId} AND b.archived_at IS NULL AND NOT ${OWNS}
    ORDER BY lower(b.name), b.id`);
}

const isManager = (a: Actor) => a.principal.kind === "member" && a.principal.role === "admin";
const OWNS = sql`(o.kind = 'member' AND o.deactivated_at IS NULL)`;

/**
 * Named by its owner, who stays on it with full editing, or by a manager once the owner has left, is
 * switched off or became a guest (the leaver keeps no place on it). In the app, recently signed in.
 */
export async function setBoardOwner(tx: Tx, actor: Actor, input: { boardId: Id; ownerId: Id }): Promise<void> {
  requireUiRecentAuth(actor);
  await lockWorkspace(tx, actor.principal.workspaceId);
  const b = await one<Record<string, unknown> & { owned: boolean }>(tx, sql`
    SELECT b.*, ${OWNS} AS owned FROM board b JOIN principal o ON o.id = b.owner_id
    WHERE b.id = ${input.boardId} AND b.workspace_id = ${actor.principal.workspaceId} AND b.archived_at IS NULL`);
  if (!b) throw notFound("board");
  const board = boardRowFrom(b);
  const mine = b.owned && board.ownerId === actor.principal.id;
  if (!mine && (b.owned || !isManager(actor))) {
    if (board.visibility === "private") throw notFound("board");
    throw new DomainError("forbidden", "Only the board's owner can hand it to someone else.");
  }
  if (input.ownerId === board.ownerId) throw invalid("That person already owns this board.");
  if (!(await one(tx, sql`SELECT 1 FROM principal o WHERE o.id = ${input.ownerId} AND o.workspace_id = ${board.workspaceId} AND ${OWNS} FOR SHARE`)))
    throw invalid("A board's owner must be a member of the organisation.");
  await tx.execute(sql`UPDATE board SET owner_id = ${input.ownerId} WHERE id = ${board.id}`);
  await tx.execute(sql`DELETE FROM board_member WHERE board_id = ${board.id} AND principal_id IN (${input.ownerId}, ${board.ownerId})`);
  if (mine) await tx.execute(sql`INSERT INTO board_member (board_id, principal_id, preset, added_by) VALUES (${board.id}, ${board.ownerId}, 'edit_all', ${board.ownerId})`);
  // Managers read the log, so a private board's name isn't in it.
  await recordSecurityEvent(tx, { kind: "board.owner_changed", actor, subjectId: input.ownerId, detail: { board: board.visibility === "private" ? "a private board" : board.name } });
  await tellAddedToBoard(tx, { workspaceId: board.workspaceId, boardId: board.id, principalId: input.ownerId, actorId: actor.principal.id, message: `${actor.principal.name} made you this board's owner.` });
}
