import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { Condition } from "@/lib/core/query/ast";
import { resolveOperand, resolveScalar, validateCondition } from "@/lib/core/query/compile";
import type { EditPreset, FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { CLIENT_ACCOUNT, findClientAccount } from "@/lib/clients/accounts";
import type { ConfigOp, Issue, OpOf } from "@/lib/changesets/ops";
import { validationError } from "@/lib/changesets/ops";
import type { Resolver } from "@/lib/changesets/execute";
import { validateAutomation, type ActionT, type AutomationDefinitionT } from "../contract";
import { ExprError, splitPath, templatePaths } from "./expr";
import { EMAIL_LOOKUP_REFUSED, SENDER_KEYS } from "./payload";
import { emailTemplate } from "@/lib/inbound/endpoints";
import { compilePlan, INTERPRETER_VERSION, type Plan } from "./plan";
import { BOOKING_PROPS, TIME_ENTRY_PROPS, validateRowCondition } from "./rowcond";
import { cancelRunUnchecked } from "./runs";
import { liveHolders, type Holder } from "./live-refs";
import { parseCron } from "@/lib/core/recurrence/cron";
import { currentCalendarVersionId, loadCalendarVersion } from "@/lib/core/calendar/calendar";
import { addBusinessMs, shiftBusinessDays } from "@codefox/shared/calendar/business-time.ts";
import { parseDateOffset } from "@/lib/core/recurrence/time-triggers";
import { aiMode } from "@/lib/ai/mode";
import { admissionRefusal, loadAiSettings } from "@/lib/ai/settings";
import { aiSecurityEvent } from "@/lib/ai/security-hook";
import { AI_STEP_KEYS, TARGET_TYPES, UPDATES_INPUT } from "@/lib/ai/step/prompt";
import { NOT_FOR_AI_TEXT } from "@/lib/ai/step/marks";
import { readsAiColumn } from "@/lib/ai/columns/read";
import { loadGraph, type Graph } from "@/lib/core/computed/graph";
import { needsRecord } from "../record-steps";
import { checklistBoard } from "../adapters/local";
import { subscriptionChanged } from "@/lib/suite-events/subscribe";
import { isUuid } from "@/lib/ids";

/**
 * Automations are changed only by these change-set operations, all BEHAVIOURAL. Each `definition` change
 * is a new immutable version.
 * Publishing grants the automation's own service principal its boards at `preset`: that grant is the
 * authority every run acts with, re-checked at each action.
 * A change set that archives or converts something a RUNNING or WAITING run's version references is
 * refused unless it also cancels those runs.
 */

export interface AutomationOpContext {
  tx: Tx;
  workspaceId: Id;
  system: Actor;
  appliedBy?: Id;
  proposal?: { id: Id; version: number } | null;
}

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

/**
 * `choices`: `fieldId:choiceId` for every choice a version names. The archive guard refuses anything
 * listed here while a live run holds it.
 */
interface Refs { fields: Set<Id>; stages: Set<Id>; boards: Set<Id>; types: Set<Id>; choices: Set<string>; slaPolicies: Set<Id>; documentTemplates: Set<Id>; policies: Set<Id> }
const refsJson = (r: Refs) => ({
  fields: [...r.fields].sort(), stages: [...r.stages].sort(), boards: [...r.boards].sort(), types: [...r.types].sort(), choices: [...r.choices].sort(),
  slaPolicies: [...r.slaPolicies].sort(), documentTemplates: [...r.documentTemplates].sort(), policies: [...r.policies].sort(),
});

/** A configuration reference by id or key (contract.ts `ref`), as a WHERE clause. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const byIdOrKey = (ref: string) => (UUID_RE.test(ref) ? sql`id = ${ref}::uuid` : sql`key = ${ref}`);

async function slaPolicyOf(tx: Tx, ws: Id, ref: string, type: ObjectTypeDef, refs: Refs): Promise<Id> {
  const p = await one<{ id: Id }>(tx, sql`SELECT id FROM sla_policy WHERE ${byIdOrKey(ref)} AND workspace_id = ${ws} AND object_type_id = ${type.id} AND archived_at IS NULL`);
  if (!p) throw invalid(`There's no SLA policy "${ref}" for ${type.name}.`, { reason: "unknown_reference" });
  refs.slaPolicies.add(p.id);
  return p.id;
}

async function documentTemplateOf(tx: Tx, ws: Id, ref: string, type: ObjectTypeDef, refs: Refs): Promise<Id> {
  const t = await one<{ id: Id }>(tx, sql`
    SELECT id FROM document_template WHERE ${byIdOrKey(ref)} AND workspace_id = ${ws} AND object_type_id = ${type.id} AND archived_at IS NULL AND current_version > 0`);
  if (!t) throw invalid(`There's no published document template "${ref}" for ${type.name}.`, { reason: "unknown_reference" });
  refs.documentTemplates.add(t.id);
  return t.id;
}

function choiceRefs(f: FieldDef, v: unknown, refs: Refs): void {
  if (!f.options.choices) return;
  for (const x of Array.isArray(v) ? v : [v]) {
    const c = f.options.choices.find((c2) => c2.id === x || c2.label === x);
    if (c) refs.choices.add(`${f.id}:${c.id}`);
  }
}

async function lookupFor(tx: Tx, defs: ObjectTypeDef): Promise<(id: Id) => ObjectTypeDef | undefined> {
  const m = new Map<Id, ObjectTypeDef>([[defs.id, defs]]);
  for (const f of defs.fields) {
    const t = f.options.targetObjectTypeId;
    if (t && !m.has(t)) m.set(t, await loadTypeDefs(tx, t));
  }
  return (id) => m.get(id);
}

function fieldOf(defs: ObjectTypeDef, key: string, refs: Refs, what = "field"): FieldDef {
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) throw invalid(`${defs.name} has no ${what} "${key}".`);
  refs.fields.add(f.id);
  return f;
}

function statusField(defs: ObjectTypeDef, key: string, refs: Refs): FieldDef {
  const f = fieldOf(defs, key, refs, "status field");
  if (f.type !== "status") throw invalid(`${f.name} isn't a status field.`);
  return f;
}

function conditionRefs(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined, refs: Refs): void {
  if ("all" in c) return c.all.forEach((x) => conditionRefs(x, defs, lookup, refs));
  if ("any" in c) return c.any.forEach((x) => conditionRefs(x, defs, lookup, refs));
  if ("not" in c) return conditionRefs(c.not, defs, lookup, refs);
  if ("event" in c) {
    if (c.event === "actor_is") return;
    const f = fieldOf(defs, c.field, refs);
    if (c.event !== "changed" && f.type === "status") {
      const s = (defs.stages.get(f.id) ?? []).find((x) => x.key === c.value || x.id === c.value);
      if (!s) throw invalid(`${f.name} has no stage "${String(c.value)}".`);
      refs.stages.add(s.id);
    }
    if (c.event !== "changed") choiceRefs(f, c.value, refs);
    return;
  }
  if ("linked" in c) {
    const f = fieldOf(defs, c.linked.field, refs);
    const t = f.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
    if (t && "where" in c.linked) conditionRefs(c.linked.where, t, lookup, refs);
    return;
  }
  if ("field" in c.left) {
    const f = fieldOf(defs, c.left.field, refs);
    if (f.type === "status" && "right" in c) {
      for (const v of Array.isArray(c.right) ? c.right : [c.right]) {
        const s = (defs.stages.get(f.id) ?? []).find((x) => x.id === v);
        if (s) refs.stages.add(s.id);
      }
    }
    if ("right" in c) choiceRefs(f, c.right, refs);
  }
}

/** Typed text there is accepted by the shape and can never match. */
const HOLDS_PERSON = new Set(["person", "people", "vote", "changed_by"]);

/** Why a stored condition can never work, in words, or null. */
export function neverWorks(c: Condition, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined): string | null {
  const first = (list: Condition[]) => list.reduce<string | null>((found, x) => found ?? neverWorks(x, defs, lookup), null);
  if ("all" in c) return first(c.all);
  if ("any" in c) return first(c.any);
  if ("not" in c) return neverWorks(c.not, defs, lookup);
  if ("linked" in c) {
    const f = defs.fields.find((x) => x.key === c.linked.field);
    const target = f?.options.targetObjectTypeId ? lookup(f.options.targetObjectTypeId) : undefined;
    return target && "where" in c.linked ? neverWorks(c.linked.where, target, lookup) : null;
  }
  const key = "event" in c ? ("field" in c ? c.field : undefined) : "left" in c && "field" in c.left ? c.left.field : undefined;
  const f = defs.fields.find((x) => x.key === key);
  if (!f) return null;
  if ("left" in c && "right" in c) {
    // A number or a date compared with anything else passes the shape too, and is refused each time it is
    // read.
    try {
      const info = resolveOperand(defs, c.left);
      if (["number", "integer", "date", "datetime"].includes(info.kind)) for (const v of [c.right].flat()) resolveScalar(defs, info, v, null);
    } catch (e) {
      if (!isDomainError(e)) throw e;
      return `The condition can never work: ${e.message}`;
    }
  }
  const person = HOLDS_PERSON.has(f.type);
  if (!person && f.type !== "link" && f.type !== "dependency" && f.type !== "team") return null;
  const value: unknown = "event" in c ? ("value" in c ? c.value : undefined) : "right" in c ? c.right : undefined;
  const typed = [value].flat().find((v) => typeof v === "string" && !isUuid(v));
  if (typed === undefined) return null;
  return `The condition compares ${f.name} with the typed text “${String(typed)}”, so it can never work. Pick ${person ? "a person" : f.type === "team" ? "a team" : "a record"} instead.`;
}

function storedCondition(c: unknown, defs: ObjectTypeDef, lookup: (id: Id) => ObjectTypeDef | undefined, refs: Refs, context: "state" | "event" = "event"): Condition {
  const v = validateCondition(c, defs, context, lookup);
  const problem = neverWorks(v, defs, lookup);
  if (problem) throw invalid(problem);
  conditionRefs(v, defs, lookup, refs);
  return v;
}

/**
 * A linked record's type, a system row, or an entry of an inbound event's list (`payload`: any key; a
 * missing one fails the step).
 */
type ItemOf = ObjectTypeDef | "rows" | "payload" | null;
const isDefs = (x: ItemOf): x is ObjectTypeDef => typeof x === "object" && x !== null;

function checkTemplate(v: unknown, subject: ObjectTypeDef | null, item: ItemOf, refs: Refs, extra: string[] = [], steps: ReadonlySet<string> = new Set(), aiSteps: ReadonlySet<string> = new Set()): void {
  if (typeof v !== "string" || !v.includes("{{")) return;
  let paths: string[];
  try { paths = templatePaths(v); } catch (e) { throw invalid(e instanceof ExprError ? e.message : "That expression isn't valid."); }
  for (const p of paths) {
    const [head, key] = splitPath(p);
    if (p === "today" || p === "now" || head === "trigger" || head === "run" || extra.includes(head)) continue;
    // Only a response kept by an EARLIER top-level step.
    if (head.startsWith("step.")) {
      // An ai_step's answer has fixed keys (`text`, `value`, an email draft's `subject`).
      if (aiSteps.has(head.slice(5))) {
        if ((AI_STEP_KEYS as readonly string[]).includes(key ?? "")) continue;
        throw invalid(`"{{${p}}}" isn't part of an AI step's answer: read .text, .value or .subject.`);
      }
      if (steps.has(head.slice(5))) continue;
      throw invalid(`"{{${p}}}" reads a step output that no earlier step keeps (call_webhook \`as\`).`);
    }
    const attrs = ["id", "title", "number", "display_id", "board", CLIENT_ACCOUNT];
    const known = (d: ObjectTypeDef) => {
      if (key === undefined) return false;
      if (attrs.includes(key)) return true;
      const f = d.fields.find((x) => x.key === key && !x.archivedAt);
      if (f) refs.fields.add(f.id);
      return !!f;
    };
    if (head === "record" && subject && known(subject)) continue;
    if (head === "item" && (item === "rows" || item === "payload")) continue;
    if (head === "item" && isDefs(item) && known(item)) continue;
    throw invalid(`"{{${p}}}" isn't available in this automation.`);
  }
}

/** Field types a `find_record` may look up (single scalar values with a unique index). */
const LOOKUP_TYPES = new Set(["text", "email", "phone", "url", "number"]);

async function boardOfId(tx: Tx, ws: Id, ref: string, refs: Refs, hides?: (boardId: Id) => boolean): Promise<{ id: Id; objectTypeId: Id }> {
  const b = await one<{ id: Id; object_type_id: Id }>(tx, sql`SELECT id, object_type_id FROM board WHERE ${byIdOrKey(ref)} AND workspace_id = ${ws} AND archived_at IS NULL`);
  // Refused exactly like a board that doesn't exist, before any type check could say what it holds.
  if (!b || hides?.(b.id)) throw invalid("That board doesn't exist.");
  refs.boards.add(b.id);
  refs.types.add(b.object_type_id);
  return { id: b.id, objectTypeId: b.object_type_id };
}

export async function resolveDefinition(tx: Tx, ws: Id, defs: ObjectTypeDef, input: unknown, opts: { hides?: (boardId: Id) => boolean } = {}): Promise<{ definition: AutomationDefinitionT; refs: Refs }> {
  const v = validateAutomation(input);
  if (!v.ok) {
    if (v.reason === "ai_step_nested") throw invalid("An AI step can't sit inside a branch, a loop or a timeout branch: later steps read its answer by name.", { reason: "ai_step_nested" });
    throw validationError((v.error?.issues ?? []).map((i) => ({ path: ["definition", ...i.path], code: "schema", message: i.message })), "That automation isn't valid.");
  }
  const def = structuredClone(v.value);
  const refs: Refs = { fields: new Set(), stages: new Set(), boards: new Set(), types: new Set([defs.id]), choices: new Set(), slaPolicies: new Set(), documentTemplates: new Set(), policies: new Set() };
  const lookup = await lookupFor(tx, defs);
  const t = def.trigger;
  if (t.kind === "record.updated") for (const k of t.fields ?? []) fieldOf(defs, k, refs);
  if (t.kind === "record.derived_changed") for (const k of t.fields) if (!isComputed(fieldOf(defs, k, refs))) throw invalid(`"${k}" isn't a calculated field.`);
  if (t.kind === "record.stage_changed") {
    // A named status field holds the stages; without one, any status field does.
    const watched = t.field ? [statusField(defs, t.field, refs)] : defs.fields.filter((f) => f.type === "status");
    for (const s of [t.from, t.to]) {
      if (!s) continue;
      const hit = watched.flatMap((f) => defs.stages.get(f.id) ?? []).find((x) => x.key === s && !x.archivedAt);
      if (!hit) throw invalid(t.field ? `${watched[0]!.name} has no stage "${s}".` : `${defs.name} has no stage "${s}".`);
      refs.stages.add(hit.id);
    }
  }
  if (t.kind === "record.field_matches") (t as { where: unknown }).where = storedCondition(t.where, defs, lookup, refs);
  if (t.kind === "date.reached") {
    const f = fieldOf(defs, t.field, refs);
    if (f.type !== "date" && f.type !== "datetime") throw invalid(`${f.name} isn't a date field.`);
    if (t.offset !== undefined) {
      try { parseDateOffset(t.offset); } catch { throw invalid(`"${t.offset}" isn't an offset like -2bd, +3d, 4h or 30m.`); }
    }
  }
  if (t.kind === "record.idle" && (t.for.unit === "business_days" || t.for.unit === "business_hours")) {
    const cal = await loadCalendarVersion(tx, await currentCalendarVersionId(tx, ws, null));
    try {
      if (t.for.unit === "business_days") shiftBusinessDays(cal, new Date(), t.for.amount);
      else addBusinessMs(cal, new Date(), t.for.amount * 3_600_000);
    } catch {
      throw invalid("The idle period exceeds this calendar's range. Choose a shorter period.");
    }
  }
  if (t.kind === "schedule") {
    try { parseCron(t.cron); } catch { throw invalid(`"${t.cron}" isn't a five-field cron expression.`); }
  }
  if ((t.kind === "sla.warning" || t.kind === "sla.breached") && t.policy) t.policy = await slaPolicyOf(tx, ws, t.policy, defs, refs);
  // Only a named, sourced rule guarantees a subject. A generated record is never the subject.
  let sourced = true;
  if (t.kind === "recurrence.due" && t.rule) {
    const match = UUID_RE.test(t.rule) ? sql`id = ${t.rule}` : sql`key = ${t.rule}`;
    const rule = await one<{ id: Id; sourced: boolean }>(tx, sql`
      SELECT id, source_record_id IS NOT NULL AS sourced FROM recurrence_rule WHERE workspace_id = ${ws} AND ${match}`);
    if (!rule) throw invalid(`There's no recurrence rule "${t.rule}".`, { reason: "unknown_reference" });
    t.rule = rule.id;
    sourced = rule.sourced;
  }
  if (def.conditions !== undefined) def.conditions = storedCondition(def.conditions, defs, lookup, refs);

  const steps = new Set<string>();
  const inbound = t.kind === "webhook.received" || t.kind === "email.received" || t.kind === "suite.event";
  // And whether the run has a record by now: an ai_step's answer lands on the run's record.
  const aiSteps = new Set<string>();
  let hasRecord = !(inbound || t.kind === "schedule" || (t.kind === "recurrence.due" && !sourced));
  const tpl = (v: unknown, item: ItemOf, extra: string[] = []) => checkTemplate(v, defs, item, refs, extra, steps, aiSteps);
  /**
   * Publishes only while the workspace's AI switch and the step feature are on. The instruction holds no
   * expression, so no record value reaches the system prompt. An input is never a link field (those records
   * are read only through a lookup or rollup the audience check governs). The target is never an email or
   * URL field, and an email draft goes to one of the record's own email or person fields.
   */
  const checkAiStep = async (a: Extract<ActionT, { kind: "ai_step" }>): Promise<void> => {
    const no = admissionRefusal(await loadAiSettings(tx, ws), "step", aiMode());
    if (no) throw invalid(`AI steps need AI switched on: ${no.message}`, { reason: "ai_step_disabled" });
    if (!hasRecord) throw invalid("An AI step writes to the run's record, and this trigger has none: add a step that finds it first (after a webhook or suite event).", { reason: "ai_step_needs_record" });
    if (a.instruction.includes("{{")) throw invalid("An AI step's instruction is configuration: it can't contain expressions (its inputs carry the data).", { reason: "ai_instruction" });
    for (const input of a.inputs) {
      if (/\{\{\s*updates\./.test(input)) {
        if (input.trim() !== UPDATES_INPUT) throw invalid(`The record's updates are an input of their own: write ${UPDATES_INPUT} alone.`, { reason: "ai_input" });
        continue;
      }
      tpl(input, null);
      for (const p of templatePaths(input)) {
        const [head, key] = splitPath(p);
        const f = head === "record" ? defs.fields.find((x) => x.key === key && !x.archivedAt) : undefined;
        if (f && fieldType(f.type).storage === "link") throw invalid(`${f.name} links records: an AI step reads them only through a lookup or rollup column.`, { reason: "ai_input" });
      }
    }
    if ("field" in a.output) {
      const f = fieldOf(defs, a.output.field, refs);
      const allowed = TARGET_TYPES[a.task];
      if (isComputed(f) || !allowed.includes(f.type)) {
        throw invalid(f.type === "email" || f.type === "url"
          ? `An AI step never writes an email address or a link: ${f.name} can't be its target.`
          : `A ${a.task} step can't fill ${f.name}: pick a ${allowed.map((x) => x.replace("_", " ")).join(", ")} field.`, { reason: "ai_target" });
      }
      if (a.task === "classify" && !(f.options.choices ?? []).some((c) => !c.archived)) throw invalid(`${f.name} has no labels to classify into.`, { reason: "ai_target" });
    } else {
      if (a.task === "classify" || a.task === "extract") throw invalid("A draft is text: use a summarise or draft step for it.", { reason: "ai_target" });
      if (a.output.draft === "email") {
        const f = fieldOf(defs, a.output.to, refs);
        if (!["email", "person", "people"].includes(f.type)) throw invalid(`${f.name} isn't an email or person field.`, { reason: "ai_target" });
      }
    }
  };
  /**
   * AI text, from a step or an AI column, never becomes an address, a person, a link or a title. This is the
   * static case; a marked value is refused at the write (lib/ai/step/marks.ts).
   */
  let graph: Graph | undefined;
  const noAiInto = async (v: unknown, name: string, type: string | null, item: ItemOf): Promise<void> => {
    if (type !== null && !NOT_FOR_AI_TEXT.has(type)) return;
    let paths: string[] = [];
    try { paths = typeof v === "string" && v.includes("{{") ? templatePaths(v) : []; } catch { return; }
    const step = paths.map((p) => splitPath(p)[0]).find((h) => h.startsWith("step.") && aiSteps.has(h.slice(5)));
    if (step) throw invalid(`An AI step's answer never becomes an address, a person, a link or a title: ${name} can't take {{${step}}}.`, { reason: "ai_target" });
    for (const p of paths) {
      const [head, key] = splitPath(p);
      const on = head === "record" ? defs : head === "item" && isDefs(item) ? item : null;
      const f = on && key ? on.fields.find((x) => x.key === key && !x.archivedAt) : undefined;
      if (f && readsAiColumn(graph ??= await loadGraph(tx, ws, { fresh: true }), f.id)) // fresh: this change set may have just added the column
        throw invalid(`An AI column's value never becomes an address, a person, a link or a title: ${name} can't take {{${p}}}.`, { reason: "ai_target" });
    }
  };
  // The run has no record: the step would publish and then fail every run.
  const noRecord = t.kind === "recurrence.due"
    ? "This step needs a record. Choose a recurrence rule with a source record."
    : t.kind === "schedule"
    ? "A schedule runs without a record, so this step has nothing to act on. To act on each record, start from a date or record trigger."
    : t.kind === "email.received"
      ? "An email never picks a record, so this step has nothing to act on. Create a record from the email instead."
      : "This step acts on the run's record, and the event has none yet: add a step that finds the record first.";
  const checkAction = async (a: ActionT, item: ItemOf): Promise<ActionT> => {
    if (!hasRecord && needsRecord(a)) throw invalid(noRecord, { reason: "needs_record" });
    const subject = isDefs(item) ? item : defs;
    switch (a.kind) {
      case "set_field": case "clear_field": {
        const on = a.target === "linked" ? (isDefs(item) ? item : null) : defs;
        if (!on) throw invalid("`target: linked` needs a for_each over linked records.");
        if (a.field === CLIENT_ACCOUNT) {
          // The system field "client account", set by key; an automation may set it, a client never can.
          if (a.kind === "set_field") {
            tpl(a.value, item);
            if (typeof a.value === "string" && !a.value.includes("{{") && !(await findClientAccount(tx, ws, a.value)))
              throw invalid(`There's no client account "${a.value}".`);
            if (a.value !== null && typeof a.value !== "string") throw invalid("The client account is set by its key.");
          }
          return a;
        }
        const f = fieldOf(on, a.field, refs);
        if (isComputed(f) || fieldType(f.type).storage === "none") throw invalid(`${f.name} can't be set.`);
        if (a.kind === "set_field") {
          tpl(a.value, item);
          if (!(typeof a.value === "string" && a.value.includes("{{"))) choiceRefs(f, a.value, refs);
          await noAiInto(a.value, f.name, f.type, item);
        }
        return a;
      }
      case "move_stage": {
        const moved = a.field ? [statusField(subject, a.field, refs)] : subject.fields.filter((f) => f.type === "status");
        const hit = moved.flatMap((f) => subject.stages.get(f.id) ?? []).find((s) => s.key === a.stage && !s.archivedAt);
        if (!hit) throw invalid(a.field ? `${moved[0]!.name} has no stage "${a.stage}".` : `${subject.name} has no stage "${a.stage}".`);
        refs.stages.add(hit.id);
        return a;
      }
      case "move_board": case "duplicate": {
        if (a.board) {
          const b = await boardOfId(tx, ws, a.board, refs, opts.hides);
          if (b.objectTypeId !== subject.id) throw invalid(`That board doesn't hold ${subject.name} records.`);
          return { ...a, board: b.id };
        }
        return a;
      }
      case "create_record": case "create_linked_record": case "create_from_rows": {
        const b = await boardOfId(tx, ws, a.board, refs, opts.hides);
        const target = await loadTypeDefs(tx, b.objectTypeId);
        if (a.kind === "create_record" && target.key !== a.objectType) throw invalid(`That board holds ${target.name} records, not ${a.objectType}.`);
        const map = a.kind === "create_from_rows" ? a.mapping : a.fields;
        for (const [k, e] of Object.entries(map)) {
          const f = k !== "title" ? fieldOf(target, k, refs) : null;
          tpl(e, item, a.kind === "create_from_rows" ? ["row"] : []);
          await noAiInto(e, f ? f.name : "its title", f?.type ?? null, item);
        }
        if (a.kind !== "create_record") {
          const from = a.kind === "create_from_rows" ? defs : subject;
          const fwd = from.fields.find((f) => f.key === a.link && !f.archivedAt && fieldType(f.type).storage === "link" && !f.options.inverseOf);
          const back = target.fields.find((f) => f.key === a.link && !f.archivedAt && f.type === "link" && f.options.targetObjectTypeId === from.id);
          if (!fwd && !back) throw invalid(`"${a.link}" doesn't link a ${target.name} to a ${from.name}.`);
          refs.fields.add((fwd ?? back)!.id);
        }
        if (a.kind === "create_linked_record" && a.once !== undefined) {
          const f = fieldOf(target, a.once, refs);
          if (!f.isUnique) throw invalid(`${f.name} isn't unique, so it can't say whether the record was already made. Make it unique first.`, { reason: "lookup_field" });
          if (!(a.once in a.fields)) throw invalid(`Give the new record its ${f.name}: that is what says whether it was already made.`, { reason: "once_value" });
        }
        if (a.kind === "create_from_rows" && a.where) validateRowCondition(a.where, a.source === "time_entry" ? TIME_ENTRY_PROPS : BOOKING_PROPS);
        return { ...a, board: b.id };
      }
      case "assign": {
        const f = fieldOf(subject, a.field, refs);
        if (f.type !== "person" && f.type !== "people") throw invalid(`${f.name} isn't a person field.`);
        if (a.to.by === "person_field") {
          const src = fieldOf(subject, a.to.field, refs);
          // An AI column's suggestion is no assignment until a person accepts it.
          if (readsAiColumn(graph ??= await loadGraph(tx, ws, { fresh: true }), src.id))
            throw invalid(`${src.name} is an AI suggestion: it becomes an assignment only when a person accepts it, never through an automation.`, { reason: "ai_target" });
        }
        return a;
      }
      case "notify":
        for (const t2 of a.to) if (t2.by === "person_field") fieldOf(subject, t2.field, refs);
        tpl(a.message, item);
        return a;
      case "create_checklist":
        // Each item is a child record's title, so AI text is refused there too.
        for (const i of a.items) { tpl(i, item); await noAiInto(i, "a checklist item's title", null, item); }
        return a;
      case "send_email": {
        // By id or key; stored as the id.
        const t = UUID_RE.test(a.template) ? await emailTemplate(tx, ws, a.template)
          : await one<{ id: Id; subject: string; body: string }>(tx, sql`SELECT id, subject, body FROM email_template WHERE workspace_id = ${ws} AND key = ${a.template} AND archived_at IS NULL`);
        if (!t) throw invalid("That email template doesn't exist or was archived.");
        const f = fieldOf(subject, a.to, refs);
        if (!["email", "person", "people"].includes(f.type)) throw invalid(`${f.name} isn't an email or person field.`);
        tpl(t.subject, item);
        tpl(t.body, item);
        return { ...a, template: t.id };
      }
      case "call_webhook": {
        let u: URL;
        try { u = new URL(a.url); } catch { throw invalid("That isn't a valid URL."); }
        if (u.username || u.password) throw invalid("A webhook URL can't carry credentials.");
        if (u.protocol !== "https:" && u.protocol !== "http:") throw invalid("Only http(s) URLs can be called.");
        // Never an expression, so no record or response value can aim the call.
        if (a.url.includes("{{") || /%7B%7B/i.test(u.href)) throw invalid("A webhook URL can't contain expressions.");
        for (const e of Object.values(a.body ?? {})) tpl(e, item);
        return a;
      }
      case "find_record": {
        if (!inbound) throw invalid("Finding a record by an event's data needs a webhook or suite trigger; other triggers already have their record.", { reason: "find_needs_inbound" });
        // An email can't pick the record until a verified sender field exists.
        if (t.kind === "email.received") throw invalid(EMAIL_LOOKUP_REFUSED, { reason: "find_after_email" });
        const f = fieldOf(defs, a.field, refs);
        if (isComputed(f) || !LOOKUP_TYPES.has(f.type)) throw invalid(`${f.name} can't be looked up: use a text, email, phone, URL or number field.`, { reason: "lookup_field" });
        if (!f.isUnique) throw invalid(`${f.name} isn't unique, so it can't say which record an event is about. Make it unique first.`, { reason: "lookup_field" });
        const m = /^\{\{\s*trigger\.([a-z_][a-z0-9_]*)\s*\}\}$/.exec(a.equals);
        if (!m) throw invalid("A lookup matches one of the event's own values, written {{trigger.<key>}}.", { reason: "lookup_value" });
        // Who sent an inbound event isn't verified, so it never picks a record.
        if (SENDER_KEYS.has(m[1]!)) throw invalid("An inbound sender isn't verified, so it can't pick the record an automation acts on.", { reason: "sender_identity" });
        if (a.orCreate) {
          const b = await boardOfId(tx, ws, a.orCreate.board, refs, opts.hides);
          if (b.objectTypeId !== defs.id) throw invalid(`That board doesn't hold ${defs.name} records.`);
          for (const [k, e] of Object.entries(a.orCreate.fields)) {
            if (k !== "title") fieldOf(defs, k, refs);
            // Nothing has a record yet: only the event can say what the new one holds.
            if (/\{\{\s*(record|item|step)\./.test(e)) throw invalid("A record made because none was found can only take the event's own values.", { reason: "lookup_value" });
            tpl(e, null);
          }
          return { ...a, orCreate: { ...a.orCreate, board: b.id } };
        }
        return a;
      }
      case "branch":
        return { ...a, if: storedCondition(a.if, defs, lookup, refs) as never,
          then: await Promise.all(a.then.map((x) => checkAction(x as ActionT, item))) as never,
          else: await Promise.all(a.else.map((x) => checkAction(x as ActionT, item))) as never };
      case "for_each": {
        let it: ItemOf;
        let where = a.where;
        let over = a.over;
        if ("trigger" in a.over) {
          // A list in the inbound event. Its items are outside data, not records.
          if (t.kind !== "webhook.received" && t.kind !== "suite.event") throw invalid("Only a webhook or suite event carries lists to go through.", { reason: "payload_needs_inbound" });
          if (where) throw invalid("Items of an event's list can't be filtered with a condition.");
          it = "payload";
        } else if ("link" in a.over) {
          const f = fieldOf(defs, a.over.link, refs);
          if (fieldType(f.type).storage !== "link" || !f.options.targetObjectTypeId) throw invalid(`${f.name} isn't a link field.`);
          it = await loadTypeDefs(tx, f.options.targetObjectTypeId);
          refs.types.add(it.id);
          if (a.over.board) {
            // The linked records' board becomes a target grant (setGrants' rules apply).
            const b = await boardOfId(tx, ws, a.over.board, refs, opts.hides);
            if (b.objectTypeId !== it.id) throw invalid(`That board doesn't hold ${it.name} records.`);
            over = { ...a.over, board: b.id };
          }
          if (where) where = storedCondition(where, it, await lookupFor(tx, it), refs, "state");
        } else {
          it = "rows";
          if (where) validateRowCondition(where, a.over.rows === "time_entry" ? TIME_ENTRY_PROPS : BOOKING_PROPS);
        }
        const body: ActionT[] = [];
        for (const x of a.do) body.push(await checkAction(x as ActionT, it));
        return { ...a, over, where, do: body } as never;
      }
      case "request_approval": {
        // The policy (key or id) must exist, be active and be for the subject's type; stored as its id.
        const p = await one<{ id: Id; object_type_id: Id; name: string; current_version: number }>(tx, sql`
          SELECT id, object_type_id, name, current_version FROM approval_policy
          WHERE workspace_id = ${ws} AND archived_at IS NULL AND ${byIdOrKey(a.policy)}`);
        if (!p) throw invalid(`There's no approval policy "${a.policy}".`);
        if (p.object_type_id !== subject.id) throw invalid(`${p.name} is for a different type of record.`);
        refs.policies.add(p.id);
        // Pin the version this publish approves, never the proposer's own number.
        return { ...a, policy: p.id, policyVersion: p.current_version };
      }
      case "wait":
        tpl(a.until, null);
        return a;
      case "start_sla": case "pause_sla": case "resume_sla": case "stop_sla":
        return { ...a, policy: await slaPolicyOf(tx, ws, a.policy, subject, refs) };
      case "render_document":
        return { ...a, template: await documentTemplateOf(tx, ws, a.template, subject, refs) };
      case "wait_for": {
        const body: ActionT[] = [];
        for (const x of a.onTimeout) body.push(await checkAction(x as ActionT, null));
        return { ...a, onTimeout: body } as never;
      }
      case "ai_step":
        await checkAiStep(a);
        return a;
      default:
        return a;
    }
  };
  const actions: ActionT[] = [];
  for (const [i, a] of def.actions.entries()) {
    try {
      actions.push(await checkAction(a, null));
      if (a.kind === "call_webhook" && a.as) steps.add(a.as);
      if (a.kind === "ai_step") aiSteps.add(a.as);
      if (a.kind === "find_record") hasRecord = true;
    } catch (e) {
      if (!isDomainError(e)) throw e;
      throw validationError([{ path: ["definition", "actions", i], code: (e.details?.reason as string) ?? "invalid_action", message: e.message }]);
    }
  }
  def.actions = actions;
  return { definition: def, refs };
}

async function bumpRevision(tx: Tx, ws: Id): Promise<number> {
  const r = await one<{ rev: string }>(tx, sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws} RETURNING config_revision::text AS rev`);
  return Number(r!.rev);
}

/**
 * An automation reads as its own service principal, which no field rule covers: written by someone a rule
 * hides a field from, and approved by them alone on their own private board, it would copy that field
 * where they can read it. So a hidden field is unknown here too, with the answer a missing one gets.
 */
async function refuseHiddenRefs(tx: Tx, r: Resolver, refs: Refs): Promise<void> {
  for (const id of refs.fields) {
    if (!r.hidesField(id)) continue;
    const f = await one<{ key: string; type_name: string }>(tx, sql`
      SELECT f.key, t.name AS type_name FROM field f JOIN object_type t ON t.id = f.object_type_id WHERE f.id = ${id}`);
    throw invalid(`${f?.type_name ?? "That type"} has no field "${f?.key ?? "?"}".`);
  }
}

async function automationByKey(tx: Tx, ws: Id, key: string, opts: { archived?: boolean } = {}) {
  const a = await one<{ id: Id; object_type_id: Id; service_principal_id: Id; current_version: number; archived: boolean; name: string }>(tx, sql`
    SELECT id, object_type_id, service_principal_id, current_version, archived_at IS NOT NULL AS archived, name
    FROM automation WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!a || (a.archived && !opts.archived)) throw invalid(`There's no automation "${key}".`, { code: "unknown_reference" });
  return a;
}

/** The named boards, or every non-private board of the type the proposer can read. */
async function scopeBoards(tx: Tx, r: Resolver, ws: Id, typeId: Id, keys: string[] | undefined): Promise<Id[]> {
  if (keys) {
    const out: Id[] = [];
    for (const k of keys) {
      const b = await r.board(k);
      if (b.objectTypeId !== typeId) throw invalid(`Board ${k} holds a different type of record.`);
      out.push(b.id);
    }
    return [...new Set(out)];
  }
  const all = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM board WHERE workspace_id = ${ws} AND object_type_id = ${typeId} AND archived_at IS NULL AND visibility <> 'private' ORDER BY key`);
  const ids = all.map((b) => b.id).filter((id) => !r.hides(id));
  if (!ids.length) throw invalid("There's no board for this automation to act on.");
  return ids;
}

/**
 * A target board must be one the proposer can read, and a PRIVATE one must also be in the scope, so its
 * owner is the one who approves.
 */
async function setGrants(tx: Tx, r: Resolver, automationId: Id, principalId: Id, scope: Id[], targets: Id[], preset: EditPreset, by: Id): Promise<void> {
  for (const b of targets) {
    if (scope.includes(b)) continue;
    const row = await one<{ visibility: string }>(tx, sql`SELECT visibility FROM board WHERE id = ${b}`);
    if (!row || r.hides(b)) throw invalid("That board doesn't exist.", { code: "unknown_reference" });
    if (row.visibility === "private") throw invalid("An automation can write to a private board only if that board is in its scope (`boards`).");
  }
  await tx.execute(sql`DELETE FROM automation_grant WHERE automation_id = ${automationId}`);
  for (const b of new Set([...scope, ...targets])) {
    await tx.execute(sql`
      INSERT INTO automation_grant (automation_id, principal_id, board_id, preset, scope, granted_by)
      VALUES (${automationId}, ${principalId}, ${b}, ${preset}, ${scope.includes(b)}, ${by})`);
  }
}

/** Not to a record a loop reaches through a link. */
const addsChecklist = (a: ActionT): boolean => a.kind === "create_checklist"
  || (a.kind === "branch" && [...a.then, ...a.else].some(addsChecklist))
  || (a.kind === "wait_for" && a.onTimeout.some(addsChecklist))
  || (a.kind === "for_each" && !("link" in a.over) && a.do.some(addsChecklist));

/** Where nothing may sit under the type, every run would fail at the step. */
async function refuseChecklistNowhere(tx: Tx, principalId: Id, defs: ObjectTypeDef, d: AutomationDefinitionT): Promise<void> {
  if (d.actions.some(addsChecklist) && !(await checklistBoard(tx, principalId, defs.id)))
    throw invalid(`A checklist has nowhere to go: nothing can sit under ${defs.name} records on these boards. In the board's menu choose Manage columns, then Sub-records, tick ${defs.name} and save this again.`);
}

/** A repeat is heard only on its own board: named from another, the automation would save and never run. */
async function refuseRepeatElsewhere(tx: Tx, automationId: Id): Promise<void> {
  const away = await one(tx, sql`
    SELECT 1 FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    JOIN recurrence_rule rr ON rr.id::text = v.definition->'trigger'->>'rule'
    WHERE a.id = ${automationId} AND a.trigger_kind = 'recurrence.due'
      AND NOT EXISTS (SELECT 1 FROM automation_grant g WHERE g.automation_id = a.id AND g.scope AND g.board_id = rr.board_id)`);
  if (away) throw invalid("That repeat is on another board, so this automation would never run. Choose a repeat on this automation's own board, or add the repeat's board to the automation.");
}

async function versionTargets(tx: Tx, automationId: Id): Promise<Id[]> {
  const v = await rows<{ boards: Id[] }>(tx, sql`
    SELECT ARRAY(SELECT jsonb_array_elements_text(v.refs->'boards')) AS boards
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.id = ${automationId}`);
  return [...new Set(v.flatMap((x) => x.boards))];
}

async function insertVersion(o: AutomationOpContext, automationId: Id, version: number, definition: AutomationDefinitionT, refs: Refs, revision: number): Promise<Plan> {
  const plan = compilePlan(definition);
  // Versions with the same live predicate share transition memory. An edit
  // to the predicate starts fresh, without erasing a queued dispatch's bit.
  let matchVersion = 0;
  if (definition.trigger.kind === "record.field_matches" && version > 1) {
    const previous = await one<{ match_version: number }>(o.tx, sql`
      SELECT v.match_version FROM automation a JOIN automation_version v
        ON v.automation_id = a.id AND v.version = a.current_version
      WHERE a.id = ${automationId} AND v.definition->'trigger' = ${JSON.stringify(definition.trigger)}::jsonb`);
    matchVersion = previous?.match_version ?? version;
  }
  await o.tx.execute(sql`
    INSERT INTO automation_version (automation_id, version, definition, plan, refs, config_revision, interpreter_version,
                                    published_by, proposal_id, proposal_version, match_version)
    VALUES (${automationId}, ${version}, ${JSON.stringify(definition)}::jsonb, ${JSON.stringify(plan)}::jsonb,
            ${JSON.stringify(refsJson(refs))}::jsonb, ${revision}, ${INTERPRETER_VERSION}, ${o.appliedBy ?? o.system.principal.id},
            ${o.proposal?.id ?? null}, ${o.proposal?.version ?? null}, ${matchVersion})`);
  return plan;
}

export type AutomationOp = OpOf<"create_automation"> | OpOf<"update_automation"> | OpOf<"archive_automation"> | OpOf<"restore_automation"> | OpOf<"cancel_automation_runs">;
export const AUTOMATION_OPS = new Set(["create_automation", "update_automation", "archive_automation", "restore_automation", "cancel_automation_runs"]);
export const isAutomationOp = (op: ConfigOp): op is AutomationOp => AUTOMATION_OPS.has(op.op);

export async function applyAutomationOp(o: AutomationOpContext, r: Resolver, op: AutomationOp): Promise<void> {
  const { tx, workspaceId: ws } = o;
  const by = o.appliedBy ?? o.system.principal.id;
  switch (op.op) {
    case "create_automation": {
      if (await one(tx, sql`SELECT 1 FROM automation WHERE workspace_id = ${ws} AND key = ${op.key}`)) throw invalid(`There's already an automation "${op.key}".`);
      const defs = await r.type(op.objectType);
      const { definition, refs } = await resolveDefinition(tx, ws, defs, op.definition, { hides: (b) => r.hides(b) });
      await refuseHiddenRefs(tx, r, refs);
      const boards = await scopeBoards(tx, r, ws, defs.id, op.boards);
      const revision = await bumpRevision(tx, ws);
      const principalId = newId();
      await tx.execute(sql`
        INSERT INTO principal (id, workspace_id, kind, name, capabilities)
        VALUES (${principalId}, ${ws}, 'automation', ${`Automation: ${op.name}`}, ARRAY['records.read','records.write']::text[])`);
      const id = newId();
      await tx.execute(sql`
        INSERT INTO automation (id, workspace_id, key, name, object_type_id, service_principal_id, current_version, trigger_kind)
        VALUES (${id}, ${ws}, ${op.key}, ${op.name}, ${defs.id}, ${principalId}, 1, ${definition.trigger.kind})`);
      await insertVersion(o, id, 1, definition, refs, revision);
      await setGrants(tx, r, id, principalId, boards, [...refs.boards], op.preset ?? "edit_content", by);
      await refuseChecklistNowhere(tx, principalId, defs, definition);
      await refuseRepeatElsewhere(tx, id);
      // A suite trigger is heard only once Foxden Admin is asked for its event (lib/suite-events/subscribe.ts).
      if (definition.trigger.kind === "suite.event") await subscriptionChanged(tx);
      return;
    }
    case "update_automation": {
      const a = await automationByKey(tx, ws, op.key);
      const s = op.set;
      const revision = await bumpRevision(tx, ws);
      if (s.name !== undefined) {
        await tx.execute(sql`UPDATE automation SET name = ${s.name} WHERE id = ${a.id}`);
        await tx.execute(sql`UPDATE principal SET name = ${`Automation: ${s.name}`} WHERE id = ${a.service_principal_id}`);
      }
      if (s.definition !== undefined) {
        const defs = await loadTypeDefs(tx, a.object_type_id);
        const { definition, refs } = await resolveDefinition(tx, ws, defs, s.definition, { hides: (b) => r.hides(b) });
        await refuseHiddenRefs(tx, r, refs);
        const version = (await one<{ v: number }>(tx, sql`SELECT max(version)::int AS v FROM automation_version WHERE automation_id = ${a.id}`))!.v + 1;
        await insertVersion(o, a.id, version, definition, refs, revision);
        // The external-send opt-in covers what an admin saw: a new definition applied by anyone else withdraws it.
        if (!(await one(tx, sql`SELECT 1 FROM principal WHERE id = ${by} AND kind = 'member' AND role = 'admin'`))) {
          if (await one(tx, sql`DELETE FROM automation_ai_external_send WHERE automation_id = ${a.id} RETURNING automation_id`))
            await aiSecurityEvent(tx, { kind: "ai_external_send.withdrawn", actorId: by, subjectRef: op.key });
        }
        // The columns of a trial an earlier build ran (NEVER_LIVE in ../view/visible.ts): saving ends it.
        await tx.execute(sql`UPDATE automation SET current_version = ${version}, trigger_kind = ${definition.trigger.kind},
          shadow_version = NULL, shadow_until = NULL, shadow_trigger_kind = NULL WHERE id = ${a.id}`);
        if (definition.trigger.kind === "suite.event") await subscriptionChanged(tx);
      }
      // Grants follow the scope, the preset and the CURRENT version's targets.
      const cur = await rows<{ board_id: Id; preset: EditPreset; scope: boolean }>(tx, sql`SELECT board_id, preset, scope FROM automation_grant WHERE automation_id = ${a.id}`);
      const scope = s.boards !== undefined ? await scopeBoards(tx, r, ws, a.object_type_id, s.boards) : cur.filter((x) => x.scope).map((x) => x.board_id);
      await setGrants(tx, r, a.id, a.service_principal_id, scope, await versionTargets(tx, a.id), s.preset ?? cur[0]?.preset ?? "edit_content", by);
      if (s.definition !== undefined) await refuseChecklistNowhere(tx, a.service_principal_id, await loadTypeDefs(tx, a.object_type_id), s.definition as AutomationDefinitionT);
      if (s.definition !== undefined || s.boards !== undefined) await refuseRepeatElsewhere(tx, a.id);
      return;
    }
    case "archive_automation":
    case "restore_automation": {
      const a = await automationByKey(tx, ws, op.key, { archived: true });
      const archive = op.op === "archive_automation";
      if (a.archived === archive) throw invalid(`${a.name} is already ${archive ? "archived" : "active"}.`);
      await bumpRevision(tx, ws);
      await tx.execute(sql`UPDATE automation SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${a.id}`);
      if (archive) return;
      // It starts from now: the dates, idle records and schedules that passed while it was archived are not caught up on.
      await tx.execute(sql`UPDATE trigger_sweep_mark SET swept_to = now() WHERE watch_key LIKE ${`automation:${a.id}:%`}`);
      if (await one(tx, sql`SELECT 1 FROM automation WHERE id = ${a.id} AND trigger_kind = 'suite.event'`)) await subscriptionChanged(tx);
      return;
    }
    case "cancel_automation_runs": {
      const a = await automationByKey(tx, ws, op.automation, { archived: true });
      const live = await rows<{ id: Id }>(tx, sql`
        SELECT id FROM automation_run WHERE automation_id = ${a.id} AND state IN ('running','waiting')
          ${op.versions?.length ? sql`AND version = ANY(ARRAY[${sql.join(op.versions.map((v) => sql`${v}`), sql`, `)}]::int[])` : sql``}
        ORDER BY id`);
      await bumpRevision(tx, ws);
      for (const run of live) await cancelRunUnchecked(tx, run.id);
      return;
    }
  }
}

/**
 * An issue is anything the set archived or converted that a live run's version still references, unless
 * the set cancelled those runs too.
 */
export async function liveRunIssues(tx: Tx, r: Resolver, ops: ConfigOp[], ws: Id): Promise<Issue[]> {
  const touched: Array<{ index: number; kind: "fields" | "stages" | "boards" | "types"; id: Id; label: string }> = [];
  const issues: Issue[] = [];
  for (const [index, op] of ops.entries()) {
    try {
      if (op.op === "archive_field" || op.op === "convert_field") {
        const { field } = await r.field(op.objectType, op.key, { archived: true });
        touched.push({ index, kind: "fields", id: field.id, label: `${op.objectType}.${op.key}` });
      } else if (op.op === "update_field" && op.set.choices !== undefined) {
        // Removing (or re-creating) a choice a live run names is incompatible.
        const { field } = await r.field(op.objectType, op.key, { archived: true });
        // The field as the set left it (the resolver holds definitions from before the ops ran).
        const cur = await one<{ ids: Id[] }>(tx, sql`
          SELECT ARRAY(SELECT c->>'id' FROM jsonb_array_elements(COALESCE(options->'choices', '[]'::jsonb)) c
                       WHERE NOT COALESCE((c->>'archived')::boolean, false)) AS ids FROM field WHERE id = ${field.id}`);
        const now = (cur?.ids ?? []).map((c) => `${field.id}:${c}`);
        const hits = await liveHolders(tx, sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(v.refs->'choices', '[]'::jsonb)) c(x)
          WHERE c.x LIKE ${`${field.id}:%`} AND NOT (c.x = ANY(ARRAY[${sql.join([...now, ""].map((x) => sql`${x}`), sql`, `)}]::text[])))`);
        issues.push(...hits.map((h) => dependentIssue(index, h, `a choice of ${op.objectType}.${op.key} it uses`)));
      } else if (op.op === "update_stage" && op.set.category !== undefined) {
        const { defs, field } = await r.field(op.objectType, op.field, { archived: true });
        const s = (defs.stages.get(field.id) ?? []).find((x) => x.key === op.key);
        if (s) touched.push({ index, kind: "stages", id: s.id, label: `${op.objectType}.${op.field}.${op.key}` });
      } else if (op.op === "archive_automation") {
        // An archived automation must not keep acting through runs it already started.
        const hits = await liveHolders(tx, sql`a.key = ${op.key} AND a.workspace_id = ${ws}`);
        issues.push(...hits.map((h) => dependentIssue(index, h, "it")));
      } else if (op.op === "update_approval_policy" || op.op === "archive_approval_policy") {
        // A live run that will request the policy, or waits on an open approval created from it, depends on it.
        const p = await one<{ id: Id }>(tx, sql`SELECT id FROM approval_policy WHERE workspace_id = ${ws} AND key = ${op.key}`);
        if (p) {
          const hits = await liveHolders(tx, sql`((v.refs->'policies') @> jsonb_build_array(${p.id}::text)
            OR EXISTS (SELECT 1 FROM approval ap WHERE ap.run_id = r.id AND ap.policy_id = ${p.id}::uuid AND ap.state = 'open'))`);
          issues.push(...hits.map((h) => dependentIssue(index, h, `approval policy ${op.key}`)));
        }
      } else if (op.op === "archive_stage") {
        const { defs, field } = await r.field(op.objectType, op.field, { archived: true });
        const s = (defs.stages.get(field.id) ?? []).find((x) => x.key === op.key);
        if (s) touched.push({ index, kind: "stages", id: s.id, label: `${op.objectType}.${op.field}.${op.key}` });
      } else if (op.op === "archive_board") {
        const b = await r.board(op.key, { archived: true });
        touched.push({ index, kind: "boards", id: b.id, label: op.key });
      } else if (op.op === "archive_object_type") {
        const t = await r.type(op.key, { archived: true });
        touched.push({ index, kind: "types", id: t.id, label: op.key });
      }
    } catch (e) {
      if (!isDomainError(e)) throw e;
    }
  }
  for (const t of touched) {
    const hits = await liveHolders(tx, sql`((v.refs->${t.kind}) @> jsonb_build_array(${t.id}::text)
        ${t.kind === "boards" ? sql`OR EXISTS (SELECT 1 FROM automation_grant g WHERE g.automation_id = r.automation_id AND g.board_id = ${t.id}::uuid)` : sql``})`);
    issues.push(...hits.map((h) => dependentIssue(t.index, h, t.label)));
  }
  // An automation acting on a board the proposer can't read is counted, never named.
  const named = [...new Set(issues.filter((i) => i.code === "dependent_runs").map((i) => /automation "([^"]+)"/.exec(i.message)?.[1]).filter((k): k is string => !!k))];
  if (named.length) {
    const scope = await rows<{ key: string; board_id: Id }>(tx, sql`
      SELECT a.key, g.board_id FROM automation a JOIN automation_grant g ON g.automation_id = a.id AND g.scope
      WHERE a.workspace_id = ${ws} AND a.key = ANY(ARRAY[${sql.join(named.map((k) => sql`${k}`), sql`, `)}]::text[])`);
    const hidden = new Set(scope.filter((g) => !r.canRead(g.board_id)).map((g) => g.key));
    for (const i of issues) {
      const k = /automation "([^"]+)"/.exec(i.message)?.[1];
      if (k && hidden.has(k)) i.message = i.message.replace(/ of automation "[^"]+" \(versions? [^)]*\)/, " of an automation on a board you can't see");
    }
  }
  return issues;
}

const dependentIssue = (index: number, h: Holder, what: string): Issue => ({
  path: ["operations", index], code: "dependent_runs",
  message: `${h.runs} running or waiting run${h.runs === 1 ? "" : "s"} of automation "${h.key}" (version${h.versions.length === 1 ? "" : "s"} ${h.versions.join(", ")}) use${h.runs === 1 ? "s" : ""} ${what}. Cancel them in this change set (cancel_automation_runs) first.`,
});

/**
 * The boards approval follows from: those its service principal holds now, the scope it names, and its new
 * targets. `defaultScope`: no scope named on create, so every non-private board of the type.
 */
export async function automationReach(tx: Tx, r: Resolver, ws: Id, op: AutomationOp): Promise<{ boardIds: Id[]; defaultScope: boolean }> {
  const ids = new Set<Id>();
  const key = op.op === "cancel_automation_runs" ? op.automation : op.key;
  if (op.op !== "create_automation") {
    const held = await rows<{ board_id: Id }>(tx, sql`
      SELECT g.board_id FROM automation_grant g JOIN automation a ON a.id = g.automation_id WHERE a.workspace_id = ${ws} AND a.key = ${key}`);
    for (const h of held) ids.add(h.board_id);
  }
  const scope = op.op === "create_automation" ? op.boards : op.op === "update_automation" ? op.set.boards : undefined;
  for (const k of scope ?? []) {
    try { ids.add((await r.board(k, { archived: true })).id); } catch { }
  }
  const definition = op.op === "create_automation" ? op.definition : op.op === "update_automation" ? op.set.definition : undefined;
  const refsNamed = [...new Set(boardRefsIn(definition))];
  const named = refsNamed.filter((x) => UUID.test(x));
  // A board named by key counts like one named by id.
  for (const k of refsNamed.filter((x) => !UUID.test(x))) {
    try { ids.add((await r.board(k)).id); } catch { }
  }
  if (named.length) {
    const found = await rows<{ id: Id }>(tx, sql`
      SELECT id FROM board WHERE workspace_id = ${ws} AND id = ANY(ARRAY[${sql.join(named.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
    // A board the proposer can't read is left out, so the authority check can't say it exists; the preview
    // refuses it exactly like a missing one.
    for (const b of found) if (!r.hides(b.id)) ids.add(b.id);
  }
  return { boardIds: [...ids], defaultScope: op.op === "create_automation" && !op.boards };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function boardRefsIn(v: unknown): string[] {
  if (Array.isArray(v)) return v.flatMap(boardRefsIn);
  if (!v || typeof v !== "object") return [];
  return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => (k === "board" && typeof x === "string" ? [x] : boardRefsIn(x)));
}
