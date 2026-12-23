import { definitionHashSql } from "@/lib/public/scope";
import { sql } from "drizzle-orm";
import { loadAccessScope } from "@/lib/access/boards";
import type { Actor } from "@/lib/access/actor";
import { isMachineChannel } from "@/lib/access/capabilities";
import { bumpSchemaGeneration, holdTypes, takeTypeGateExclusive } from "@/lib/core/ddl/manager";
import { invalidateTypeDefs, loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { normaliseUnit, unitProblem } from "@/lib/core/fields/units";
import { isChipColour } from "@/lib/core/fields/colours";
import { fieldType, isComputed, patternProblem, validateFieldOptions } from "@/lib/core/fields/registry";
import { assertNoComputedReaders, invalidateLabelReaders } from "@/lib/core/computed/define";
import { normalise } from "@/lib/core/normalise";
import {
  resolveWatch, addField, addStage, createBoard, createObjectType, removeBoardMember, setAllowedParents, setBoardMember,
  setBoardVisibility, setFieldArchived, setFormula, setStageEntryRule,
} from "@/lib/core/schema/commands";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, FieldOptions, Id, ObjectTypeDef } from "@/lib/core/types";
import { applyTypeSettingsPatch, isDeadlineType, isMainStatusType, isMyWorkPersonType, type TypeSettings } from "@/lib/core/roles";
import { one, pgCode, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { cardLayoutProblem, compactLayout } from "@/lib/core/card/layout";
import { tellAddedToBoard } from "@/lib/core/card/notify";
import { conversionToRestore, dryRunConversion, runConversion, type ConversionReport } from "./conversion/convert";
import { compactSchedule, scheduleProblem } from "@/lib/core/schedule/settings";
import { planTarget } from "./conversion/rules";
import type { ConfigOp, FieldOptionsInput, Issue, OpOf } from "./ops";
import { validationError } from "./ops";
import { assertMayChangeDefinition, validateViewDefinition } from "@/lib/core/views/commands";
import type { ViewDefinition, ViewKind } from "@/lib/core/views/types";
import { compileContextFor } from "@/lib/core/query/list";
import { keepHidden } from "@/lib/ui/field-rules";
import { dependentsOf, familyOf, revalidateDependent } from "./views";
import { markWidgetsStale, namedTo, revalidateWidget, widgetDependentsOf } from "@/lib/dashboards/dependents";
import { applyAutomationOp, liveRunIssues } from "@/lib/automations/engine/publish";
import { applyApprovalPolicyOp } from "@/lib/core/approvals/policy";
import { applyCfgOp } from "@/lib/cfg/apply";
import { applyConfigEntityOp } from "@/lib/config/appliers";
import { applySetBoardPortal, onBoardReferenceChanged, portalAfterOps } from "@/lib/portal/config";
import { applyAccessOp, isAccessOp } from "@/lib/access/rules/apply";
import { accessProblems, newProblems } from "@/lib/access/rules/check";
import { applyClientAccountOp } from "@/lib/clients/accounts";
import { applySetBoardClient, type BoardClientReport } from "@/lib/clients/board-client";
import { applySetBoardReference } from "@/lib/clients/same-account";
import { assertMayConfigureAiColumn, setAiColumnDefinition } from "@/lib/ai/columns/commands";
import { applyUpdateWorkspace } from "@/lib/core/workspace/settings";
import { applyFolderOp, folderIdOf } from "@/lib/core/workspace/folders";

/**
 * The SAME code serves preview (in a transaction the caller rolls back; a conversion is measured by its
 * dry run) and apply, so the diff is exact.
 * WHO may make each change is decided by the proposal layer, not here: the appliers run as the System
 * actor. Operations written here take the workspace config lock and the type's exclusive gate, and bump
 * the schema generation.
 */

export interface ExecOptions {
  mode: "preview" | "apply";
  workspaceId: Id;
  system: Actor;
  /**
   * Whose view of the workspace resolves board keys: a board they can't read is "unknown", like a missing
   * one.
   */
  proposer: Actor;
  /** Owner for a create_board that names none (the approving human). */
  defaultOwnerId: Id | null;
  proposal?: { id: Id; version: number } | null;
  /** apply: who started it (conversion history). */
  appliedBy?: Id;
  /** apply: the applier; with the proposer, the only viewers of a conversion's value samples. */
  applier?: Actor;
  /** apply: each conversion's impact, measured under the gate before it writes. */
  checkConversion?: (index: number, report: ConversionReport) => void;
  /**
   * preview: dry runs computed before the gates were taken, by op index. Used only for a conversion no
   * earlier op of the set touches; any other is dry-run at its own position.
   */
  dryRuns?: Map<number, ConversionReport>;
}

export interface ExecResult {
  conversions: Map<number, ConversionReport>;
  /** Boards created, by key → id, visibility, owner. */
  createdBoards: Map<string, { id: Id; visibility: string; ownerId: Id }>;
  /** Each set_board_client, by op index: how many records it leaves, gives or hides. */
  boardClients: Map<number, BoardClientReport>;
}

/** How long a change set waits for a type's exclusive gate; the DDL manager's lock_timeout is the same. */
export const GATE_WAIT_MS = 5_000;

const unknown = (what: string, key: string) => new DomainError("validation", `There's no ${what} "${key}".`, { code: "unknown_reference" });
const invalid = (m: string) => new DomainError("validation", m);

/** The currency a money column takes when it names none. */
async function workspaceCurrency(tx: Tx, workspaceId: Id): Promise<string> {
  return (await one<{ currency: string }>(tx, sql`SELECT currency FROM workspace WHERE id = ${workspaceId}`))?.currency ?? "GBP";
}

async function lockConfig(tx: Tx, workspaceId: Id): Promise<void> {
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${workspaceId}`);
}

async function typeChange(tx: Tx, workspaceId: Id, typeId: Id, write: () => Promise<unknown>): Promise<void> {
  await lockConfig(tx, workspaceId);
  await takeTypeGateExclusive(tx, typeId);
  await write();
  await bumpSchemaGeneration(tx, typeId);
  invalidateTypeDefs(typeId);
}

export class Resolver {
  private readable: Set<Id> | null = null;
  private existing: Set<Id> | null = null;
  private hiddenFields: ReadonlyMap<Id, Id> = new Map();
  /** Type keys already looked up: a key names one type for good. */
  private types = new Map<string, Id>();
  constructor(private tx: Tx, private ws: Id, private proposer: Actor) {}

  /** Boards that existed before the change set, and which of them the proposer can read. */
  async init(): Promise<void> {
    const scope = await loadAccessScope(this.tx, this.proposer);
    this.existing = new Set(scope.boards.keys());
    this.readable = new Set(scope.grants.keys());
    this.hiddenFields = scope.rules.hidden;
  }

  /** A field hidden from the proposer is answered exactly like one that doesn't exist. */
  hidesField(fieldId: Id | null | undefined): boolean {
    return !!fieldId && this.hiddenFields.has(fieldId);
  }

  canRead(boardId: Id): boolean {
    return !!this.readable?.has(boardId);
  }

  async type(key: string, opts: { archived?: boolean } = {}): Promise<ObjectTypeDef> {
    const id = this.types.get(key) ?? (await one<{ id: Id }>(this.tx, sql`SELECT id FROM object_type WHERE workspace_id = ${this.ws} AND key = ${key}`))?.id;
    if (!id) throw unknown("object type", key);
    this.types.set(key, id);
    const defs = await loadTypeDefs(this.tx, id);
    if (defs.archivedAt && !opts.archived) throw unknown("object type", key);
    return defs;
  }

  async field(typeKey: string, key: string, opts: { archived?: boolean } = {}): Promise<{ defs: ObjectTypeDef; field: FieldDef }> {
    const defs = await this.type(typeKey, { archived: true });
    const field = defs.fields.find((f) => f.key === key);
    if (!field || (field.archivedAt && !opts.archived) || this.hidesField(field.id)) throw unknown(`field on ${typeKey}`, key);
    return { defs, field };
  }

  /** An existing board the proposer can't read (created-in-this-set boards are theirs). */
  hides(boardId: Id): boolean {
    return this.existing!.has(boardId) && !this.readable!.has(boardId);
  }

  async board(key: string, opts: { archived?: boolean } = {}): Promise<{ id: Id; objectTypeId: Id; ownerId: Id; visibility: string; archived: boolean }> {
    const b = await one<{ id: Id; object_type_id: Id; owner_id: Id; visibility: string; archived: boolean }>(this.tx, sql`
      SELECT id, object_type_id, owner_id, visibility, archived_at IS NOT NULL AS archived FROM board WHERE workspace_id = ${this.ws} AND key = ${key}`);
    // Reported exactly like a board that doesn't exist (no existence leak).
    if (!b || (this.existing!.has(b.id) && !this.readable!.has(b.id)) || (b.archived && !opts.archived)) throw unknown("board", key);
    return { id: b.id, objectTypeId: b.object_type_id, ownerId: b.owner_id, visibility: b.visibility, archived: b.archived };
  }

  async principal(ref: string, opts: { memberOnly?: boolean } = {}): Promise<{ id: Id; kind: string }> {
    const p = await one<{ id: Id; kind: string }>(this.tx, sql`
      SELECT id, kind FROM principal WHERE workspace_id = ${this.ws} AND deactivated_at IS NULL AND kind <> 'client'
        AND (email = ${ref.toLowerCase()} OR key = ${ref} OR id::text = ${ref.toLowerCase()})`); // The app names people by id (emails stay on the server). Never a client.
    if (!p) throw unknown("person or agent", ref);
    if (opts.memberOnly && p.kind !== "member") throw invalid(`${ref} can't own a board: only members of the organisation can.`);
    return p;
  }
}

/** Option keys → ids (link target type, backlink's forward field). */
async function resolveOptions(r: Resolver, input: FieldOptionsInput | undefined): Promise<Record<string, unknown>> {
  if (!input) return {};
  const { target, targetBoards, inverseOf, ...rest } = input;
  const out: Record<string, unknown> = { ...rest };
  if (targetBoards) {
    if (target || inverseOf) throw invalid("Choose either specific boards or a record type for a link.");
    out.targetBoardIds = await Promise.all(targetBoards.map(async (key) => (await r.board(key)).id));
  }
  if (target) {
    const t = await r.type(target);
    out.targetObjectTypeId = t.id;
    if (inverseOf) {
      const fwd = t.fields.find((f) => f.key === inverseOf);
      if (!fwd) throw unknown(`field on ${target}`, inverseOf);
      out.inverseOf = fwd.id;
    }
  } else if (inverseOf) throw invalid("A backlink needs its target type.");
  return out;
}

/**
 * `null` clears a unit or money display. Money columns keep their currency: their values are minor units
 * of it.
 */
function numberDisplay(field: FieldDef, options: FieldOptions, unit: FieldOptions["unit"] | null | undefined, currency: string | null | undefined): FieldOptions {
  const calcNumber = isComputed(field) && field.options.resultType === "number";
  if (field.type !== "number" && !calcNumber) {
    throw invalid(field.type === "currency" || field.options.resultType === "currency"
      ? `${field.name} is money already: its currency stays as it was set.`
      : `${field.name} isn't a number, so it has no unit or currency to show.`);
  }
  if (currency !== undefined && !calcNumber) throw invalid(`${field.name} is a number column: give it a unit, or make a money column.`);
  if (currency !== undefined && currency !== null && !/^[A-Z]{3}$/.test(currency)) throw invalid("Currency must be an ISO 4217 code.");
  if (unit !== undefined && unit !== null) {
    const bad = unitProblem(unit);
    if (bad) throw invalid(bad);
  }
  const next: FieldOptions = { ...options };
  if (unit !== undefined) { if (unit === null) delete next.unit; else { next.unit = normaliseUnit(unit); delete next.currency; } }
  if (currency !== undefined) { if (currency === null) delete next.currency; else { next.currency = currency; delete next.unit; } }
  return next;
}

/** The full list: match by id, else by label; anything left out is archived. */
export function mergeChoices(field: FieldDef, input: NonNullable<OpOf<"update_field">["set"]["choices"]>): FieldOptions["choices"] {
  const existing = field.options.choices ?? [];
  const used = new Set<Id>();
  const out = input.map((c) => {
    const hit = (c.id ? existing.find((x) => x.id === c.id) : undefined) ?? existing.find((x) => !used.has(x.id) && normalise(x.label) === normalise(c.label));
    if (c.id && !hit) throw invalid(`${field.name} has no option with id ${c.id}.`);
    const id = hit?.id ?? newId();
    if (used.has(id)) throw invalid("Each choice needs a different id.");
    used.add(id);
    return { id, label: c.label, colour: c.colour ?? hit?.colour ?? "grey", ...(c.archived ? { archived: true } : {}) };
  });
  for (const x of existing) if (!used.has(x.id)) out.push({ ...x, archived: true });
  return out;
}

/**
 * Roles name live fields of the right kind that the proposer can see. Checked on what would be stored, so
 * a role a set clears is never checked and one it keeps must still hold.
 */
function checkRoles(r: Resolver, defs: ObjectTypeDef, settings: TypeSettings | null): void {
  const roles = settings?.roles;
  if (!roles) return;
  const need = (key: string | undefined, fits: (f: FieldDef) => boolean, what: string) => {
    if (!key) return;
    const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
    if (!f || r.hidesField(f.id)) throw unknown(`field on ${defs.key}`, key);
    if (!fits(f)) throw invalid(`${f.name} can't be ${what}.`);
  };
  need(roles.status, isMainStatusType, `${defs.name}'s main status: it isn't a status field`);
  need(roles.deadline?.field, isDeadlineType, `${defs.name}'s deadline: it isn't a date field`);
  need(roles.deadline?.status, isMainStatusType, "what the deadline is tracked against: it isn't a status field");
  for (const k of roles.myWorkPeople ?? []) need(k, isMyWorkPersonType, "counted for My Work: it isn't a person field");
}

/** Personal views are never configuration, so no change set can name one. */
async function viewRow(tx: Tx, boardId: Id, key: string) {
  return one<{ id: Id; kind: ViewKind; archived: boolean; locked: boolean }>(tx, sql`
    SELECT id, CASE kind WHEN 'map' THEN 'table' ELSE kind END AS kind, archived_at IS NOT NULL AS archived, locked_at IS NOT NULL AS locked
    FROM board_view WHERE board_id = ${boardId} AND key = ${key} AND owner_id IS NULL`);
}

async function runOp(tx: Tx, o: ExecOptions, r: Resolver, op: ConfigOp, index: number, out: ExecResult, earlier: ConfigOp[]): Promise<void> {
  const sys = o.system;
  const ws = o.workspaceId;
  switch (op.op) {
    case "create_object_type": {
      const parents = [];
      for (const k of op.allowedParents ?? []) parents.push((await r.type(k)).id);
      await createObjectType(tx, sys, { key: op.key, name: op.name, numberPrefix: op.numberPrefix, allowedParentTypeIds: parents });
      return;
    }
    case "update_object_type": {
      const t = await r.type(op.key);
      if (op.set.name) await typeChange(tx, ws, t.id, () => tx.execute(sql`UPDATE object_type SET name = ${op.set.name} WHERE id = ${t.id}`));
      if (op.set.allowedParents) {
        const ids = [];
        for (const k of op.set.allowedParents) ids.push(k === op.key ? t.id : (await r.type(k)).id);
        await setAllowedParents(tx, sys, { objectTypeId: t.id, allowedParentTypeIds: ids });
      }
      if (op.set.plural !== undefined || op.set.labels !== undefined || op.set.roles !== undefined) {
        const defs = await r.type(op.key);
        const settings = applyTypeSettingsPatch(defs.settings ?? {}, { plural: op.set.plural, labels: op.set.labels, roles: op.set.roles });
        checkRoles(r, defs, settings);
        await typeChange(tx, ws, t.id, () => tx.execute(sql`UPDATE object_type SET settings = ${settings ? JSON.stringify(settings) : null}::jsonb WHERE id = ${t.id}`));
      }
      return;
    }
    case "archive_object_type":
    case "restore_object_type": {
      const t = await r.type(op.key, { archived: true });
      const archive = op.op === "archive_object_type";
      if (!!t.archivedAt === archive) throw invalid(`${t.name} is already ${archive ? "archived" : "active"}.`);
      await typeChange(tx, ws, t.id, () => tx.execute(sql`UPDATE object_type SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${t.id}`));
      return;
    }

    case "create_field": {
      const t = await r.type(op.objectType);
      const options = await resolveOptions(r, op.options);
      if (op.options?.sourceType) {
        const via = t.fields.find((f) => f.key === op.options?.via && !f.archivedAt && !r.hidesField(f.id));
        const boards = via?.options.targetBoardIds?.filter((id) => !r.hides(id));
        if (!boards?.length || !await one(tx, sql`
          SELECT 1 FROM board b JOIN object_type t ON t.id = b.object_type_id
          WHERE b.workspace_id = ${ws} AND b.archived_at IS NULL AND t.key = ${op.options.sourceType}
            AND b.id = ANY(ARRAY[${sql.join(boards.map((id) => sql`${id}`), sql`, `)}]::uuid[])`))
          throw invalid("Choose a record type from the selected boards you can read.");
        const source = await r.type(op.options.sourceType);
        const field = source.fields.find((f) => f.key === op.options?.sourceField || f.id === op.options?.sourceField);
        if (r.hidesField(field?.id)) throw unknown("source field", op.options.sourceField!);
      }
      // A money column that names no currency is counted in the workspace's.
      if (op.type === "currency" && options.currency === undefined) options.currency = await workspaceCurrency(tx, ws);
      await addField(tx, sys, {
        objectTypeId: t.id, key: op.key, name: op.name, type: op.type, options,
        required: op.required, isUnique: op.unique, defaultValue: op.default, validation: op.validation ?? null,
        locked: op.locked, position: op.position,
      });
      // The proposer must read every board an AI column's inputs reach.
      if (op.type === "ai") await assertMayConfigureAiColumn(tx, o.proposer, (await r.field(op.objectType, op.key)).field.id);
      if (op.description) {
        const t2 = await r.type(op.objectType);
        await typeChange(tx, ws, t2.id, () => tx.execute(sql`UPDATE field SET description = ${op.description} WHERE object_type_id = ${t2.id} AND key = ${op.key} AND dropped_at IS NULL`));
      }
      return;
    }
    case "update_field": {
      const { defs, field } = await r.field(op.objectType, op.key);
      if (field.conversionId) throw new DomainError("field_converting", `${field.name} is being converted.`);
      const s = op.set;
      const spec = fieldType(field.type);
      const next: FieldDef = { ...field };
      if (s.name !== undefined) next.name = s.name;
      if (s.description !== undefined) next.description = s.description || null;
      if (s.required !== undefined) {
        if (s.required && (spec.storage === "none" || ["checkbox", "changed_by", "vote"].includes(field.type) || isComputed(field))) throw invalid(`${field.name} can't be required.`);
        next.required = s.required;
      }
      if (s.locked !== undefined) next.locked = s.locked;
      if (s.position !== undefined) next.position = s.position;
      if (s.validation !== undefined) {
        const bad = patternProblem(s.validation);
        if (bad) throw invalid(bad);
        next.validation = s.validation;
      }
      let options: FieldOptions = field.options;
      // An AI column's definition (its labels included) changes through its own applier, below.
      const aiEdit = field.type === "ai" && (s.ai !== undefined || s.choices !== undefined);
      if (s.ai !== undefined && field.type !== "ai") throw invalid(`${field.name} isn't an AI column.`);
      if (s.choices !== undefined && !aiEdit) {
        if (!["select", "multi_select", "tags"].includes(field.type)) throw invalid(`${field.name} has no options.`);
        if (field.locked) throw invalid(`${field.name}'s options are locked.`);
        options = { ...options, choices: mergeChoices(field, s.choices) };
      }
      if (s.participant !== undefined) {
        if (field.type !== "person" && field.type !== "people") throw invalid("Only person fields can make participants.");
        options = { ...options, participant: s.participant || undefined };
      }
      if (s.notifyOnAssign !== undefined) {
        if (field.type !== "person" && field.type !== "people") throw invalid("Only person fields tell people they were assigned.");
        options = { ...options, notifyOnAssign: s.notifyOnAssign };
      }
      // Display, and what's recorded from now on: no value is rewritten.
      if (s.unit !== undefined || s.currency !== undefined) options = numberDisplay(field, options, s.unit, s.currency);
      if (s.clock !== undefined) {
        if (field.type !== "time" && field.type !== "world_clock") throw invalid(`${field.name} isn't a time column.`);
        options = { ...options, clock: s.clock };
      }
      if (s.watch !== undefined) {
        if (field.type !== "changed_by") throw invalid(`${field.name} isn't a "changed by" column.`);
        options = { ...options, watch: resolveWatch(defs, s.watch) };
      }
      // A computed field's options are its definition: only `formula` changes them (setFormula, below).
      const v = isComputed(field) ? { ok: true as const, value: options } : validateFieldOptions(field.type, options, newId);
      if (!v.ok) throw invalid(v.message);
      next.options = v.value;
      if (s.default !== undefined) {
        if (s.default !== null && (field.type === "changed_by" || field.type === "vote")) throw invalid(`${field.name} can't have a default.`);
        if (s.default === null) next.defaultValue = null;
        else {
          const p = spec.parse(s.default, next, { stages: defs.stages.get(field.id) ?? [] });
          if (!p.ok) throw invalid(`Default: ${p.message}`);
          next.defaultValue = p.value;
        }
      }
      await typeChange(tx, ws, defs.id, () => tx.execute(sql`
        UPDATE field SET name = ${next.name}, description = ${next.description ?? null}, required = ${next.required}, locked = ${next.locked}, position = ${next.position},
          validation = ${next.validation ? JSON.stringify(next.validation) : null}::jsonb,
          options = ${JSON.stringify(next.options)}::jsonb,
          default_value = ${next.defaultValue === null || next.defaultValue === undefined ? null : JSON.stringify(next.defaultValue)}::jsonb
        WHERE id = ${field.id}`));
      if (s.choices !== undefined) await invalidateLabelReaders(tx, ws, field.id); // Formulas read choice labels
      if (s.formula !== undefined) await setFormula(tx, sys, { fieldId: field.id, formula: s.formula });
      if (aiEdit) {
        const inputs = s.ai?.inputs?.map((k) => (k === "title" ? "title" : defs.fields.find((f) => f.key === k && !f.archivedAt)?.id ?? k));
        await setAiColumnDefinition(tx, sys, { fieldId: field.id, set: { ...s.ai, ...(inputs ? { inputs } : {}), ...(s.choices ? { choices: mergeChoices(field, s.choices) } : {}) } });
        await assertMayConfigureAiColumn(tx, o.proposer, field.id);
      }
      return;
    }
    case "archive_field":
    case "restore_field": {
      const { field } = await r.field(op.objectType, op.key, { archived: true });
      const archive = op.op === "archive_field";
      if (!!field.archivedAt === archive) throw invalid(`${field.name} is already ${archive ? "archived" : "active"}.`);
      if (field.conversionId) throw new DomainError("field_converting", `${field.name} is being converted.`);
      await setFieldArchived(tx, sys, { fieldId: field.id, archived: archive });
      if (!archive && field.type === "ai") await assertMayConfigureAiColumn(tx, o.proposer, field.id); // Restoring sends again
      return;
    }
    case "convert_field": {
      const { defs, field } = await r.field(op.objectType, op.key);
      if (isComputed(field)) throw invalid(`${field.name} is calculated: remove it and add a new field instead.`);
      await assertNoComputedReaders(tx, ws, field, "converted");
      const restoreFrom = op.restoreValues ? await conversionToRestore(tx, field.id, op.toType) : null;
      let given: Record<string, unknown> | undefined = op.options === undefined ? undefined : await resolveOptions(r, op.options);
      // Converting to money without naming a currency counts it in the workspace's.
      if (op.toType === "currency" && given?.currency === undefined) given = { ...(given ?? {}), currency: await workspaceCurrency(tx, ws) };
      const options = planTarget(field, op.toType, given, { restore: !!restoreFrom });
      const viewers = await Promise.all([o.proposer, ...(o.applier ? [o.applier] : [])].map((a) => loadAccessScope(tx, a)));
      if (o.mode === "preview") {
        const touched = earlier.some((e) => "objectType" in e && e.objectType === op.objectType &&
          (("key" in e && e.key === op.key) || ("field" in e && e.field === op.key)));
        const report = (!touched && o.dryRuns?.get(index)) || await dryRunConversion(tx, defs, { field, toType: op.toType, options, restoreFrom, viewers });
        out.conversions.set(index, report);
        // So later operations and dependents validate against the definition as it will be.
        await typeChange(tx, ws, defs.id, () => tx.execute(sql`
          UPDATE field SET type = ${op.toType}, options = ${JSON.stringify(options)}::jsonb WHERE id = ${field.id}`));
        return;
      }
      await lockConfig(tx, ws);
      await takeTypeGateExclusive(tx, defs.id);
      const fresh = await loadTypeDefs(tx, defs.id);
      const f = fresh.fields.find((x) => x.id === field.id)!;
      const { report } = await runConversion(tx, {
        workspaceId: ws, systemId: sys.principal.id, startedBy: o.appliedBy ?? sys.principal.id, proposal: o.proposal,
        check: o.checkConversion ? (rep) => o.checkConversion!(index, rep) : undefined,
      }, fresh, { field: f, toType: op.toType, options, restoreFrom, viewers });
      out.conversions.set(index, report);
      return;
    }

    case "create_stage": {
      const { field } = await r.field(op.objectType, op.field);
      if (op.colour && !isChipColour(op.colour)) throw invalid(`"${op.colour}" isn't a palette colour.`);
      await addStage(tx, sys, {
        fieldId: field.id, key: op.key, label: op.label, colour: op.colour, category: op.category, position: op.position,
        entryRule: (op.entryRule as Condition | undefined) ?? null,
      });
      return;
    }
    case "update_stage":
    case "archive_stage":
    case "restore_stage": {
      const { defs, field } = await r.field(op.objectType, op.field);
      const stage = (defs.stages.get(field.id) ?? []).find((s) => s.key === op.key);
      if (!stage) throw unknown(`stage of ${op.objectType}.${op.field}`, op.key);
      if (op.op !== "update_stage") {
        const archive = op.op === "archive_stage";
        if (!!stage.archivedAt === archive) throw invalid(`${stage.label} is already ${archive ? "archived" : "active"}.`);
        if (archive) {
          const openLeft = (defs.stages.get(field.id) ?? []).filter((s) => s.id !== stage.id && !s.archivedAt && s.category === "open");
          if (stage.category === "open" && !openLeft.length) throw invalid(`${field.name} needs at least one open stage.`);
        }
        await typeChange(tx, ws, defs.id, () => tx.execute(sql`UPDATE stage SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${stage.id}`));
        await invalidateLabelReaders(tx, ws, field.id); // Formulas read stage labels
        return;
      }
      const s = op.set;
      if (s.colour && !isChipColour(s.colour)) throw invalid(`"${s.colour}" isn't a palette colour.`);
      if (s.label !== undefined || s.colour !== undefined || s.category !== undefined || s.position !== undefined) {
        await typeChange(tx, ws, defs.id, () => tx.execute(sql`
          UPDATE stage SET label = ${s.label ?? stage.label}, colour = ${s.colour ?? stage.colour},
            category = ${s.category ?? stage.category}, position = ${s.position ?? stage.position}
          WHERE id = ${stage.id}`));
        // Formulas read a stage's label, and a progress rollup whether it counts as done.
        if ((s.label ?? stage.label) !== stage.label || (s.category ?? stage.category) !== stage.category) await invalidateLabelReaders(tx, ws, field.id);
      }
      if (s.entryRule !== undefined) await setStageEntryRule(tx, sys, { stageId: stage.id, entryRule: (s.entryRule as Condition | null) ?? null });
      return;
    }

    case "create_board": {
      const t = await r.type(op.objectType);
      const ownerId = op.owner ? (await r.principal(op.owner, { memberOnly: true })).id : o.defaultOwnerId;
      if (!ownerId) throw invalid(`Board ${op.key} needs an owner.`);
      const b = await createBoard(tx, sys, { key: op.key, name: op.name, objectTypeId: t.id, visibility: op.visibility, editPreset: op.editPreset, ownerId });
      out.createdBoards.set(op.key, { id: b.id, visibility: b.visibility, ownerId });
      return;
    }
    case "update_board": {
      const b = await r.board(op.key);
      if (op.set.name) {
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET name = ${op.set.name} WHERE id = ${b.id}`);
      }
      if (op.set.description !== undefined) {
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET description = ${op.set.description || null} WHERE id = ${b.id}`);
      }
      if (op.set.card !== undefined) {
        // Archived fields too: a rollback may name one. A layout that says nothing is stored as none.
        const card = compactLayout(op.set.card);
        const problem = card && cardLayoutProblem(card, (await loadTypeDefs(tx, b.objectTypeId)).fields);
        if (problem) throw invalid(problem);
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET card = ${card ? sql`${JSON.stringify(card)}::jsonb` : sql`NULL`} WHERE id = ${b.id}`);
      }
      if (op.set.schedule !== undefined) {
        // Fields and calendar must be live.
        const schedule = compactSchedule(op.set.schedule);
        if (schedule) {
          const calendars = new Set((await rows<{ key: string }>(tx, sql`SELECT key FROM business_calendar WHERE workspace_id = ${ws} AND archived_at IS NULL`)).map((c) => c.key));
          const problem = scheduleProblem(schedule, await loadTypeDefs(tx, b.objectTypeId), calendars);
          if (problem) throw invalid(problem);
        }
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET schedule = ${schedule ? sql`${JSON.stringify(schedule)}::jsonb` : sql`NULL`} WHERE id = ${b.id}`);
      }
      if (op.set.visibility || op.set.editPreset) {
        const cur = await one<{ visibility: "org" | "admins" | "private"; edit_preset: string }>(tx, sql`SELECT visibility, edit_preset FROM board WHERE id = ${b.id}`);
        await setBoardVisibility(tx, sys, { boardId: b.id, visibility: op.set.visibility ?? cur!.visibility, editPreset: op.set.editPreset });
      }
      if (op.set.look !== undefined) {
        const look = op.set.look && Object.fromEntries(Object.entries(op.set.look).filter(([, v]) => v !== null && v !== undefined));
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET look = ${look && Object.keys(look).length ? JSON.stringify(look) : null}::jsonb WHERE id = ${b.id}`);
      }
      if (op.set.folder !== undefined) {
        const folderId = op.set.folder === null ? null : await folderIdOf(tx, ws, op.set.folder);
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET folder_id = ${folderId} WHERE id = ${b.id}`);
      }
      if (op.set.position !== undefined) {
        await lockConfig(tx, ws);
        await tx.execute(sql`UPDATE board SET rail_position = ${op.set.position}::int WHERE id = ${b.id}`);
      }
      return;
    }
    case "update_workspace":
      await lockConfig(tx, ws);
      await applyUpdateWorkspace(tx, ws, op.set);
      return;
    case "create_folder": case "update_folder": case "archive_folder": case "restore_folder":
      await lockConfig(tx, ws);
      await applyFolderOp(tx, ws, op);
      return;
    case "archive_board":
    case "restore_board": {
      const b = await r.board(op.key, { archived: true });
      const archive = op.op === "archive_board";
      if (b.archived === archive) throw invalid(`Board ${op.key} is already ${archive ? "archived" : "active"}.`);
      await lockConfig(tx, ws);
      await tx.execute(sql`UPDATE board SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${b.id}`);
      return;
    }
    case "set_board_member": {
      const b = await r.board(op.board);
      const p = await r.principal(op.principal);
      if (await setBoardMember(tx, sys, { boardId: b.id, principalId: p.id, preset: op.preset }))
        await tellAddedToBoard(tx, { workspaceId: ws, boardId: b.id, principalId: p.id, actorId: o.proposer.principal.id });
      return;
    }
    case "remove_board_member": {
      const b = await r.board(op.board);
      const p = await r.principal(op.principal);
      if (!(await one(tx, sql`SELECT 1 FROM board_member WHERE board_id = ${b.id} AND principal_id = ${p.id}`))) throw invalid(`${op.principal} isn't a member of ${op.board}.`);
      await removeBoardMember(tx, sys, { boardId: b.id, principalId: p.id });
      return;
    }

    case "create_view": {
      const b = await r.board(op.board);
      const defs = await loadTypeDefs(tx, b.objectTypeId);
      const def = await validateViewDefinition(tx, sys, defs, op.kind, op.definition);
      if (await viewRow(tx, b.id, op.key)) throw invalid(`Board ${op.board} already has a view "${op.key}".`);
      await lockConfig(tx, ws);
      const pos = op.position ?? Number((await one<{ n: string }>(tx, sql`SELECT COALESCE(max(position), 0) + 1 AS n FROM board_view WHERE board_id = ${b.id} AND owner_id IS NULL`))!.n);
      await tx.execute(sql`
        INSERT INTO board_view (id, workspace_id, board_id, key, name, kind, definition, position)
        VALUES (${newId()}, ${ws}, ${b.id}, ${op.key}, ${op.name}, ${op.kind}, ${JSON.stringify(def)}::jsonb, ${pos})`);
      return;
    }
    case "create_automation":
    case "update_automation":
    case "archive_automation":
    case "restore_automation":
    case "cancel_automation_runs":
      return applyAutomationOp({ tx, workspaceId: ws, system: sys, appliedBy: o.appliedBy, proposal: o.proposal }, r, op);
    case "create_approval_policy":
    case "update_approval_policy":
    case "archive_approval_policy":
    case "restore_approval_policy":
      return applyApprovalPolicyOp({ tx, workspaceId: ws, system: sys, appliedBy: o.appliedBy, proposal: o.proposal }, r, op);
    case "create_calendar": case "update_calendar": case "archive_calendar": case "restore_calendar":
    case "create_sla_policy": case "update_sla_policy": case "archive_sla_policy": case "restore_sla_policy":
    case "create_recurrence_rule": case "archive_recurrence_rule": case "restore_recurrence_rule":
      return applyCfgOp({ tx, workspaceId: ws, system: sys, proposer: o.proposer, defaultOwnerId: o.defaultOwnerId }, r, op);
    case "create_record_rule": case "create_field_rule": case "update_access_rule": case "archive_access_rule": case "restore_access_rule":
    case "create_role_bundle": case "update_role_bundle": case "archive_role_bundle": case "restore_role_bundle":
      return applyAccessOp({ tx, workspaceId: ws, system: sys, proposer: o.proposer }, r, op);
    case "set_board_portal":
      return applySetBoardPortal(tx, ws, r, op);
    case "set_board_reference": {
      // Machine-forbidden (classify.ts); an admin approves it (proposals.ts). The invariants are checked under
      // the client-account lock.
      const b = await r.board(op.board);
      await lockConfig(tx, ws);
      if (await applySetBoardReference(tx, { ...b, workspaceId: ws }, op.reference)) await onBoardReferenceChanged(tx, ws, b.id);
      return;
    }
    case "set_board_client": {
      const b = await r.board(op.board, { archived: true }); // a rollback may name an archived one
      await lockConfig(tx, ws);
      out.boardClients.set(index, await applySetBoardClient(tx, ws, b.id, op, o.applier ?? o.proposer, o.mode === "preview"));
      return;
    }
    case "create_client_account":
    case "update_client_account":
    case "archive_client_account":
    case "restore_client_account":
      // Machine-forbidden (classify.ts); no board, so an admin approves them.
      await lockConfig(tx, ws);
      await applyClientAccountOp(tx, ws, op);
      return;
    case "create_document_template": case "update_document_template": case "archive_document_template": case "restore_document_template":
    case "create_email_template": case "update_email_template": case "archive_email_template": case "restore_email_template":
    case "create_dashboard": case "update_dashboard": case "archive_dashboard": case "restore_dashboard":
      return applyConfigEntityOp({ tx, workspaceId: ws, system: sys, defaultOwnerId: o.defaultOwnerId }, r, op);
    case "update_view":
    case "archive_view":
    case "restore_view": {
      const b = await r.board(op.board);
      const v = await viewRow(tx, b.id, op.key);
      if (!v) throw unknown(`view on ${op.board}`, op.key);
      await lockConfig(tx, ws);
      if (op.op !== "update_view") {
        const archive = op.op === "archive_view";
        if (v.archived === archive) throw invalid(`View ${op.key} is already ${archive ? "archived" : "active"}.`);
        await tx.execute(sql`UPDATE board_view SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${v.id}`);
        return;
      }
      // Only when the PROPOSER is the board's owner or an admin, checked at preview and again at apply, under
      // the config lock that setViewLocked also takes.
      if (op.set.definition !== undefined || (op.set.kind !== undefined && op.set.kind !== v.kind)) {
        assertMayChangeDefinition(o.proposer, b, { key: op.key, locked: v.locked });
      }
      const kind = op.set.kind ?? v.kind;
      const defs = await loadTypeDefs(tx, b.objectTypeId);
      const current = (await one<{ definition: unknown }>(tx, sql`SELECT definition - 'map' AS definition FROM board_view WHERE id = ${v.id}`))!.definition;
      let def = await validateViewDefinition(tx, sys, defs, kind, op.set.definition ?? current ?? {}, current as ViewDefinition | null);
      // The proposer saved the view as they see it; what was narrowed away for them stays as stored.
      if (op.set.definition !== undefined && kind === v.kind && current) {
        const scope = await loadAccessScope(tx, o.proposer);
        if (scope.rules.hidden.size || scope.rules.readOnly.size) def = await validateViewDefinition(tx, sys, defs, kind, keepHidden(scope, defs, (await compileContextFor(tx, scope, defs)).lookup, current as ViewDefinition, def), current as ViewDefinition);
      }
      // Column widths and group footers aren't on a public link, so changing only those doesn't pause it.
      const seen = sql`v.definition - 'widths' - 'summaries'`;
      const was = (await one<{ h: string; seen: string }>(tx, sql`SELECT ${definitionHashSql("v")} AS h, (${seen})::text AS seen FROM board_view v WHERE v.id = ${v.id}`))!;
      await tx.execute(sql`
        UPDATE board_view SET name = COALESCE(${op.set.name ?? null}, name), kind = ${kind},
          definition = ${JSON.stringify(def)}::jsonb, position = COALESCE(${op.set.position ?? null}::int, position)
        WHERE id = ${v.id}`);
      await tx.execute(sql`
        UPDATE public_link l SET definition_hash = ${definitionHashSql("v")} FROM board_view v
        WHERE v.id = ${v.id} AND l.view_id = v.id AND l.revoked_at IS NULL AND l.definition_hash = ${was.h} AND ${seen} = ${was.seen}::jsonb`);
      return;
    }
  }
}

/** Their exclusive gates are taken first, in ascending order. */
async function typesToGate(tx: Tx, ws: Id, ops: ConfigOp[]): Promise<Id[]> {
  const keys = new Set<string>();
  for (const op of ops) {
    // Rules change no table or definition, so they never take a type's gate.
    if ("objectType" in op && op.op !== "create_board" && op.op !== "create_automation" && op.op !== "create_approval_policy" && op.op !== "create_sla_policy" && op.op !== "create_document_template" && !isAccessOp(op)) keys.add(op.objectType);
    if (op.op === "update_object_type" || op.op === "archive_object_type" || op.op === "restore_object_type") keys.add(op.key);
  }
  if (!keys.size) return [];
  const r = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM object_type WHERE workspace_id = ${ws} AND key = ANY(ARRAY[${sql.join([...keys].map((k) => sql`${k}`), sql`, `)}]::text[])
    ORDER BY id`);
  return r.map((x) => x.id);
}

/** Gives a proposer a machine-readable issue path. */
function atOp(e: unknown, index: number, op: ConfigOp, machine: boolean): unknown {
  if (!isDomainError(e)) return e;
  if (e.code === "not_found") return validationError([{ path: ["operations", index], code: "unknown_reference", message: e.message }]);
  const own = e.details?.issues as Array<Issue | string> | undefined;
  // An op's own issues are relative to the op: anchor them at it. Calendars, SLA policies and recurrence
  // rules list theirs as "path: message" strings.
  const issues = (Array.isArray(own) ? own : undefined)?.map((i): Issue => {
    if (!i || typeof i !== "object" || !Array.isArray(i.path)) return { path: ["operations", index], code: (e.details?.code as string) ?? e.code, message: String(i) };
    return i.path[0] === "operations" ? i : { ...i, path: ["operations", index, ...i.path] };
  })
    ?? [{ path: ["operations", index], code: (e.details?.code as string) ?? e.code, message: e.message }];
  return new DomainError(e.code, machine ? `Operation ${index + 1} (${op.op}): ${e.message}` : e.message, { ...e.details, opIndex: index, issues });
}

export async function executeOps(tx: Tx, ops: ConfigOp[], o: ExecOptions): Promise<ExecResult> {
  const out: ExecResult = { conversions: new Map(), createdBoards: new Map(), boardClients: new Map() };
  const r = new Resolver(tx, o.workspaceId, o.proposer);
  await r.init();
  // One conversion per field per change set.
  const seen = new Set<string>();
  for (const [i, op] of ops.entries()) {
    if (op.op !== "convert_field") continue;
    const k = `${op.objectType}.${op.key}`;
    if (seen.has(k)) throw validationError([{ path: ["operations", i], code: "duplicate_conversion", message: `${k} is converted twice in one change set.` }]);
    seen.add(k);
  }
  // Lock order: workspace → type gates (ascending) → rows.
  await tx.execute(sql`SELECT id FROM workspace WHERE id = ${o.workspaceId} FOR NO KEY UPDATE`);
  holdTypes(tx);
  // Bounded: while this waits, every later writer of that type queues behind it, each holding a pool
  // connection, so a long writer or import must make the apply give up, not stall.
  await tx.execute(sql`SET LOCAL lock_timeout = ${sql.raw(`'${GATE_WAIT_MS}ms'`)}`);
  for (const id of await typesToGate(tx, o.workspaceId, ops)) {
    try {
      await takeTypeGateExclusive(tx, id);
    } catch (e) {
      if (pgCode(e) !== "55P03") throw e;
      throw new DomainError("type_busy", "Records of a type this changes are being written right now (an import or another long change), so nothing was changed. Try again in a moment.", { retryable: true });
    }
  }

  // A set is refused only for the problems it creates. Checked only when rules are in play.
  const rulesInPlay = ops.some(isAccessOp) || !!(await one(tx, sql`SELECT 1 FROM access_rule WHERE workspace_id = ${o.workspaceId} AND archived_at IS NULL LIMIT 1`));
  const accessBefore = rulesInPlay ? await accessProblems(tx, o.workspaceId) : [];

  const convertedFields: Array<{ typeId: Id; key: string; from: string; to: string; index: number; acknowledgeWidgets: boolean }> = [];
  for (const [i, op] of ops.entries()) {
    let before: { typeId: Id; type: string } | null = null;
    try {
      if (op.op === "convert_field") {
        const { defs, field } = await r.field(op.objectType, op.key);
        before = { typeId: defs.id, type: field.type };
      }
      await runOp(tx, o, r, op, i, out, ops.slice(0, i));
    } catch (e) {
      throw atOp(e, i, op, isMachineChannel(o.proposer.channel));
    }
    if (op.op === "convert_field" && before) convertedFields.push({ typeId: before.typeId, key: op.key, from: before.type, to: op.toType, index: i, acknowledgeWidgets: op.acknowledgeWidgets === true });
  }

  // A stored condition naming a converted field must still validate, and one that crosses a value family
  // must be updated in this same change set.
  const touchedViews = new Set(ops.flatMap((op) => (op.op === "update_view" || op.op === "archive_view" ? [`${op.board}:${op.key}`] : [])));
  const touchedRules = new Set(ops.flatMap((op) => (op.op === "update_stage" && op.set.entryRule !== undefined) || op.op === "archive_stage" ? [`${op.objectType}.${op.field}.${op.key}`] : []));
  const issues: Issue[] = [];
  for (const c of convertedFields) {
    for (const d of await dependentsOf(tx, o.workspaceId, c.typeId, c.key)) {
      // A view on a board the proposer can't read is never named to them.
      if (d.kind === "view" && d.boardId && r.hides(d.boardId)) {
        issues.push({ path: ["operations", c.index], code: "dependent_hidden", message: `${c.key} is used by a view on a board you can't see, so converting it needs that board's owner. Ask them to propose this change.` });
        continue;
      }
      const touched = d.kind === "view" ? touchedViews.has(d.label.replace(/^view /, "")) : touchedRules.has(d.label.replace(/^entry rule of /, ""));
      const problem = await revalidateDependent(tx, o.system, d);
      if (problem) issues.push({ path: ["operations", c.index], code: "dependent_invalid", message: `The ${d.label} no longer works after converting ${c.key}: ${problem} Update it in this change set.` });
      else if (!touched && familyOf(c.from as never) !== familyOf(c.to as never)) {
        issues.push({ path: ["operations", c.index], code: "dependent_not_updated", message: `The ${d.label} uses ${c.key}, which changes from ${c.from} to ${c.to}. Update it in this change set.` });
      }
    }
  }
  // A change set can't update a dashboard widget: one the conversion would falsify refuses it, unless
  // acknowledged (then it is marked stale and shows BROKEN, never a wrong number).
  const stale: Id[] = [];
  for (const c of convertedFields) {
    for (const w of await widgetDependentsOf(tx, o.workspaceId, c.typeId, c.key)) {
      const crosses = familyOf(c.from as never) !== familyOf(c.to as never);
      const problem = crosses ? null : await revalidateWidget(tx, w);
      if (!crosses && !problem) continue;
      if (c.acknowledgeWidgets) { stale.push(w.widgetId); continue; }
      const which = namedTo(o.proposer, w) ? `The widget "${w.title}" on the dashboard "${w.dashboardName}"` : "A dashboard widget you can't see";
      issues.push({
        path: ["operations", c.index], code: "dependent_widget",
        message: `${which} uses ${c.key}${crosses ? `, which changes from ${c.from} to ${c.to}` : `: ${problem}`}, so its numbers would be wrong. Ask its owner to change it, or set acknowledgeWidgets to convert anyway (the widget then shows as broken until it is re-saved).`,
      });
    }
  }
  // What this set archived or converted must not be in use by a live run.
  issues.push(...(await liveRunIssues(tx, r, ops, o.workspaceId)));
  // No calculated field shown more widely than its inputs; no record rule left broken.
  if (rulesInPlay || ops.some(isAccessOp)) issues.push(...newProblems(accessBefore, await accessProblems(tx, o.workspaceId)));
  if (issues.length) throw validationError(issues);
  await portalAfterOps(tx, o.workspaceId, ops);
  if (o.mode === "apply") await markWidgetsStale(tx, [...new Set(stale)]);
  return out;
}
