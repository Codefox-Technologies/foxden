import type { ConfigOp } from "@/lib/changesets/ops";
import { typeSettingsPatchBetween, type TypeSettings } from "@/lib/core/roles";
import type { Unit } from "./diff";
import { isCoreKind, type CoreKind } from "./flat";
import { WORKSPACE_SECTIONS } from "./sections";
import type { WorkspaceSection } from "./workspace-file";

/**
 * Units to change-set operations. What no operation can change (a type's number prefix, a board's type or
 * owner) is `unsupported`, said in words, never improvised.
 * Ordered by phase, then by the file's own order, so a set made from any subset of units creates what it
 * names before naming it.
 */

export interface PlanOptions {
  /** Applied to every operation: turns `$person` / `$agent` / `$team` markers into ids (lib/config/refs.ts). */
  resolve?: (op: ConfigOp) => ConfigOp;
  /** By email, for a board or dashboard whose entry names none: a template's installer. */
  defaultOwner?: string;
  /** The real registry by default. */
  sections?: readonly WorkspaceSection[];
}

export interface PlannedUnit {
  unit: Unit;
  ops: ConfigOp[];
  phases: number[];
  /** Why no operation makes this change; null when `ops` does. */
  unsupported: string | null;
}

type Props = Record<string, unknown>;
type Built = { op: ConfigOp; phase: number };

const CREATE_PHASE: Record<CoreKind, number> = {
  calendar: 10, type: 20, field: 30, stage: 40, board: 50, member: 55, view: 60, approvalPolicy: 70, slaPolicy: 72,
  documentTemplate: 74, emailTemplate: 75, recurrenceRule: 76, automation: 80, dashboard: 85,
};
const ARCHIVE_PHASE: Record<CoreKind, number> = {
  automation: 90, dashboard: 91, recurrenceRule: 92, documentTemplate: 93, emailTemplate: 93, slaPolicy: 94, approvalPolicy: 95,
  view: 96, member: 97, stage: 98, field: 99, board: 100, type: 101, calendar: 102,
};

/** A type's settings, after its fields (30 to 36), stages (40) and field defaults (41). */
const SETTINGS_PHASE = 42;

const op = (x: Record<string, unknown>): ConfigOp => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as unknown as ConfigOp;

/** Among creations: plain, links, backlinks, lookups and rollups, formulas. */
function fieldTier(p: Props): number {
  const options = (p.options ?? {}) as Props;
  if (p.type === "formula") return 4;
  if (p.type === "lookup" || p.type === "rollup") return 3;
  if ((p.type === "link" || p.type === "dependency") && options.inverseOf) return 2;
  if (p.type === "link" || p.type === "dependency") return 1;
  return 0;
}

/**
 * A computed field that reads another is made after it, so a new template's fields all apply in one pass.
 * Keyed `type.field`.
 */
function computedTiers(units: Unit[]): Map<string, number> {
  const fields = new Map<string, Props>();
  for (const u of units) if (u.kind === "field" && u.change === "create" && u.ref.type) fields.set(`${u.ref.type}.${u.ref.key}`, u.value as Props);
  const tiers = new Map<string, number>();
  const visiting = new Set<string>();
  const tierOf = (path: string): number => {
    const p = fields.get(path);
    if (!p) return 0;
    const known = tiers.get(path);
    if (known !== undefined) return known;
    const base = fieldTier(p);
    if (visiting.has(path)) return base; // A cycle: the apply refuses it, with its own words
    visiting.add(path);
    const type = path.slice(0, path.lastIndexOf("."));
    const options = (p.options ?? {}) as Props;
    const reads: string[] = [];
    if (p.type === "lookup" || p.type === "rollup") {
      const target = options.via === "children" ? options.childType
        : options.sourceType ?? (fields.get(`${type}.${String(options.via)}`)?.options as Props | undefined)?.target;
      if (typeof target === "string" && typeof options.sourceField === "string") reads.push(`${target}.${options.sourceField}`);
    } else if (p.type === "formula" && typeof p.formula === "string") {
      for (const m of p.formula.matchAll(/\{([a-z][a-z0-9_]*)\}/g)) reads.push(`${type}.${m[1]}`);
    }
    let t = base;
    for (const r of reads) {
      const q = fields.get(r);
      if (q && ["formula", "lookup", "rollup"].includes(String(q.type))) t = Math.max(t, tierOf(r) + 1);
    }
    visiting.delete(path);
    tiers.set(path, Math.min(t, 9));
    return tiers.get(path)!;
  };
  for (const path of fields.keys()) tierOf(path);
  return tiers;
}

function fieldOptions(p: Props): Props | undefined {
  const o: Props = { ...((p.options ?? {}) as Props) };
  if (p.choices) o.choices = p.choices;
  if (p.participant) o.participant = true;
  if (typeof p.notifyOnAssign === "boolean") o.notifyOnAssign = p.notifyOnAssign;
  if (p.formula) o.formula = p.formula;
  return Object.keys(o).length ? o : undefined;
}

function archiveOp(u: Unit): ConfigOp {
  const r = u.ref;
  switch (u.kind as CoreKind) {
    case "type": return op({ op: "archive_object_type", key: r.key });
    case "field": return op({ op: "archive_field", objectType: r.type, key: r.key });
    case "stage": return op({ op: "archive_stage", objectType: r.type, field: r.field, key: r.key });
    case "board": return op({ op: "archive_board", key: r.key });
    case "member": return op({ op: "remove_board_member", board: r.board, principal: r.key });
    case "view": return op({ op: "archive_view", board: r.board, key: r.key });
    case "automation": return op({ op: "archive_automation", key: r.key });
    case "approvalPolicy": return op({ op: "archive_approval_policy", key: r.key });
    case "calendar": return op({ op: "archive_calendar", key: r.key });
    case "slaPolicy": return op({ op: "archive_sla_policy", key: r.key });
    case "recurrenceRule": return op({ op: "archive_recurrence_rule", key: r.key });
    case "documentTemplate": return op({ op: "archive_document_template", key: r.key });
    case "emailTemplate": return op({ op: "archive_email_template", key: r.key });
    case "dashboard": return op({ op: "archive_dashboard", key: r.key });
  }
}

function restoreOp(u: Unit): ConfigOp {
  const r = u.ref;
  switch (u.kind as CoreKind) {
    case "type": return op({ op: "restore_object_type", key: r.key });
    case "field": return op({ op: "restore_field", objectType: r.type, key: r.key });
    case "stage": return op({ op: "restore_stage", objectType: r.type, field: r.field, key: r.key });
    case "board": return op({ op: "restore_board", key: r.key });
    case "member": return op({ op: "set_board_member", board: r.board, principal: r.key, preset: u.next.props.preset });
    case "view": return op({ op: "restore_view", board: r.board, key: r.key });
    case "automation": return op({ op: "restore_automation", key: r.key });
    case "approvalPolicy": return op({ op: "restore_approval_policy", key: r.key });
    case "calendar": return op({ op: "restore_calendar", key: r.key });
    case "slaPolicy": return op({ op: "restore_sla_policy", key: r.key });
    case "recurrenceRule": return op({ op: "restore_recurrence_rule", key: r.key });
    case "documentTemplate": return op({ op: "restore_document_template", key: r.key });
    case "emailTemplate": return op({ op: "restore_email_template", key: r.key });
    case "dashboard": return op({ op: "restore_dashboard", key: r.key });
  }
}

function createOps(u: Unit, p: Props, opts: PlanOptions, tiers?: Map<string, number>): Built[] | string {
  const r = u.ref;
  const kind = u.kind as CoreKind;
  const at = CREATE_PHASE[kind];
  switch (kind) {
    case "type": {
      const parents = (p.allowedParents as string[]) ?? [];
      const others = parents.filter((k) => k !== r.key);
      const out: Built[] = [{ op: op({ op: "create_object_type", key: r.key, name: p.name, numberPrefix: p.numberPrefix, allowedParents: others.length ? others : undefined }), phase: at }];
      // A type that nests under itself can only name itself once it exists.
      if (others.length !== parents.length) out.push({ op: op({ op: "update_object_type", key: r.key, set: { allowedParents: parents } }), phase: 21 });
      // They name its fields, so they come once the fields and stages exist.
      const settings = typeSettingsPatchBetween(null, p.settings as TypeSettings | null);
      if (settings) out.push({ op: op({ op: "update_object_type", key: r.key, set: settings }), phase: SETTINGS_PHASE });
      return out;
    }
    case "field": {
      // It names a stage, so it is set once the stages exist.
      const later = p.type === "status" && p.default !== null && p.default !== undefined;
      const out: Built[] = [{
        op: op({
          op: "create_field", objectType: r.type, key: r.key, name: p.name, type: p.type, options: fieldOptions(p),
          required: p.required || undefined, unique: p.unique || undefined, locked: p.locked || undefined,
          default: later ? undefined : p.default ?? undefined, validation: p.validation ?? undefined, position: p.position, description: p.description ?? undefined,
        }), phase: at + (tiers?.get(`${r.type}.${r.key}`) ?? fieldTier(p)),
      }];
      if (later) out.push({ op: op({ op: "update_field", objectType: r.type, key: r.key, set: { default: p.default } }), phase: 41 });
      return out;
    }
    case "stage":
      return [{ op: op({ op: "create_stage", objectType: r.type, field: r.field, key: r.key, label: p.label, colour: p.colour, category: p.category, position: p.position, entryRule: p.entryRule ?? undefined }), phase: at }];
    case "board": {
      const out: Built[] = [{ op: op({ op: "create_board", key: r.key, name: p.name, objectType: p.objectType, visibility: p.visibility, editPreset: p.editPreset, owner: p.owner ?? opts.defaultOwner }), phase: at }];
      if (p.description) out.push({ op: op({ op: "update_board", key: r.key, set: { description: p.description } }), phase: at });
      // The card names fields, which exist by now (fields come before boards).
      if (p.card) out.push({ op: op({ op: "update_board", key: r.key, set: { card: p.card } }), phase: at });
      // A chosen look, and its folder and place (the workspace section's folders come first).
      const face = Object.fromEntries((["look", "folder", "position"] as const).filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, p[k]]));
      if (Object.keys(face).length) out.push({ op: op({ op: "update_board", key: r.key, set: face as never }), phase: at });
      // Its scheduling names fields and a calendar, which exist by now.
      if (p.schedule) out.push({ op: op({ op: "update_board", key: r.key, set: { schedule: p.schedule } }), phase: at });
      return out;
    }
    case "member":
      return [{ op: op({ op: "set_board_member", board: r.board, principal: r.key, preset: p.preset }), phase: at }];
    case "view":
      return [{ op: op({ op: "create_view", board: r.board, key: r.key, name: p.name, kind: p.kind, definition: p.definition, position: p.position }), phase: at }];
    case "automation":
      return [{ op: op({ op: "create_automation", key: r.key, name: p.name, objectType: p.objectType, boards: p.boards, preset: p.preset, definition: p.definition }), phase: at }];
    case "approvalPolicy":
      return [{ op: op({ op: "create_approval_policy", key: r.key, name: p.name, objectType: p.objectType, definition: p.definition }), phase: at }];
    case "calendar":
      return [{ op: op({ op: "create_calendar", key: r.key, name: p.name, isDefault: p.isDefault || undefined, definition: p.definition }), phase: at }];
    case "slaPolicy":
      return [{ op: op({ op: "create_sla_policy", key: r.key, name: p.name, objectType: p.objectType, rank: p.rank, definition: p.definition }), phase: at }];
    case "recurrenceRule":
      return [{ op: op({ op: "create_recurrence_rule", key: r.key, definition: p.definition }), phase: at }];
    case "documentTemplate":
      return [{ op: op({ op: "create_document_template", key: r.key, name: p.name, objectType: p.objectType, body: p.body, css: p.css, page: p.page }), phase: at }];
    case "emailTemplate":
      return [{ op: op({ op: "create_email_template", key: r.key, name: p.name, subject: p.subject, body: p.body }), phase: at }];
    case "dashboard":
      return [{ op: op({ op: "create_dashboard", key: r.key, name: p.name, owner: p.owner ?? opts.defaultOwner, widgets: p.widgets }), phase: at }];
  }
}

function setOp(u: Unit, prop: string, value: unknown): Built | string {
  const r = u.ref;
  const kind = u.kind as CoreKind;
  const at = CREATE_PHASE[kind] + 1;
  const no = (what: string) => `No operation changes ${what}: change it by hand, or archive it and make a new one.`;
  const set = (x: Props) => x;
  switch (kind) {
    case "type":
      if (prop === "name" || prop === "allowedParents") return { op: op({ op: "update_object_type", key: r.key, set: set({ [prop]: value }) }), phase: 21 };
      if (prop === "settings") {
        // Only what differs, so a changed word stays additive.
        const settings = typeSettingsPatchBetween(u.current?.props.settings as TypeSettings | null, value as TypeSettings | null);
        return settings ? { op: op({ op: "update_object_type", key: r.key, set: { ...settings } }), phase: SETTINGS_PHASE } : no("nothing: the settings are already these");
      }
      return no("a type's number prefix");
    case "field": {
      if (prop === "type") {
        const p = u.next.props;
        return { op: op({ op: "convert_field", objectType: r.type, key: r.key, toType: value, options: fieldOptions(p) }), phase: 35 };
      }
      if (["name", "description", "required", "locked", "position", "validation", "default", "choices", "participant", "notifyOnAssign", "formula"].includes(prop)) {
        // A default may name a stage or choice the same set adds.
        return { op: op({ op: "update_field", objectType: r.type, key: r.key, set: set({ [prop]: value }) }), phase: prop === "default" ? 41 : 36 };
      }
      return no(prop === "unique" ? "whether a field is unique" : "a field's options other than its choices, participants and formula");
    }
    case "stage":
      return { op: op({ op: "update_stage", objectType: r.type, field: r.field, key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "board":
      if (["name", "description", "visibility", "editPreset", "card", "look", "folder", "position", "schedule"].includes(prop)) return { op: op({ op: "update_board", key: r.key, set: set({ [prop]: value }) }), phase: at };
      return no(prop === "owner" ? "a board's owner (ownership is changed by people in the app)" : "a board's record type");
    case "member":
      return { op: op({ op: "set_board_member", board: r.board, principal: r.key, preset: value }), phase: CREATE_PHASE.member };
    case "view":
      return { op: op({ op: "update_view", board: r.board, key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "automation":
      if (prop === "objectType") return no("an automation's record type");
      return { op: op({ op: "update_automation", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "approvalPolicy":
      if (prop === "objectType") return no("an approval policy's record type");
      return { op: op({ op: "update_approval_policy", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "calendar":
      return { op: op({ op: "update_calendar", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "slaPolicy":
      if (prop === "objectType") return no("an SLA policy's record type");
      return { op: op({ op: "update_sla_policy", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "recurrenceRule":
      return no("a recurrence rule's definition");
    case "documentTemplate":
      if (prop === "objectType") return no("a document template's record type");
      return { op: op({ op: "update_document_template", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "emailTemplate":
      return { op: op({ op: "update_email_template", key: r.key, set: set({ [prop]: value }) }), phase: at };
    case "dashboard":
      if (prop === "owner") return no("a dashboard's owner");
      return { op: op({ op: "update_dashboard", key: r.key, set: set({ [prop]: value }) }), phase: at };
  }
}

function planUnit(u: Unit, opts: PlanOptions, tiers?: Map<string, number>): { built: Built[] } | { unsupported: string } {
  if (!isCoreKind(u.kind)) {
    const io = (opts.sections ?? WORKSPACE_SECTIONS).find((s) => s.io?.kinds.includes(u.kind))?.io;
    if (!io) return { unsupported: `Nothing knows how to change a ${u.kind}.` };
    const r = io.plan(u);
    return typeof r === "string" ? { unsupported: r } : { built: r };
  }
  const kind = u.kind;
  switch (u.change) {
    case "create": {
      const p = u.value as Props;
      const made = createOps(u, p, opts, tiers);
      if (typeof made === "string") return { unsupported: made };
      // Made, then archived, so its history attaches to the same id.
      if (p.archived) made.push({ op: archiveOp(u), phase: ARCHIVE_PHASE[kind] });
      return { built: made };
    }
    case "set": {
      const b = setOp(u, u.prop!, u.value);
      return typeof b === "string" ? { unsupported: b } : { built: [b] };
    }
    case "archive":
      return { built: [{ op: archiveOp(u), phase: ARCHIVE_PHASE[kind] }] };
    case "restore": {
      const built: Built[] = [{ op: restoreOp(u), phase: CREATE_PHASE[kind] }];
      for (const [k, v] of Object.entries(u.with ?? {})) {
        const b = setOp(u, k, v);
        if (typeof b === "string") return { unsupported: b };
        built.push(b);
      }
      return { built };
    }
  }
}

/** A type can only name an existing parent. */
function parentsFirst(units: Unit[]): Unit[] {
  const creates = units.filter((u) => u.kind === "type" && u.change === "create");
  const byKey = new Map(creates.map((u) => [u.ref.key, u]));
  const done = new Set<Unit>();
  const sorted: Unit[] = [];
  const visit = (u: Unit, path: Set<Unit>) => {
    if (done.has(u) || path.has(u)) return; // A cycle keeps the file's order.
    path.add(u);
    for (const k of ((u.value as Props).allowedParents as string[] | undefined) ?? []) {
      const parent = byKey.get(k);
      if (parent && parent !== u) visit(parent, path);
    }
    path.delete(u);
    done.add(u);
    sorted.push(u);
  };
  for (const u of creates) visit(u, new Set());
  let i = 0;
  return units.map((u) => (u.kind === "type" && u.change === "create" ? sorted[i++]! : u));
}

export function planUnits(units: Unit[], opts: PlanOptions = {}): PlannedUnit[] {
  const tiers = computedTiers(units);
  return parentsFirst(units).map((unit) => {
    const r = planUnit(unit, opts, tiers);
    if ("unsupported" in r) return { unit, ops: [], phases: [], unsupported: r.unsupported };
    const resolve = opts.resolve ?? ((x: ConfigOp) => x);
    return { unit, ops: r.built.map((b) => resolve(b.op)), phases: r.built.map((b) => b.phase), unsupported: null };
  });
}

export function orderPlanned<P extends Pick<PlannedUnit, "ops" | "phases">>(planned: readonly P[]): Array<{ op: ConfigOp; from: P }> {
  // A scoped link resolves its board keys as it is created, so those boards come right after their types;
  // card layouts and other field-dependent edits keep their own phase.
  const targets = new Set(planned.flatMap((u) => u.ops.flatMap((o) => o.op === "create_field" ? o.options?.targetBoards ?? [] : [])));
  return planned
    .flatMap((p, ui) => p.ops.map((o, oi) => ({ op: o, from: p,
      phase: o.op === "create_board" && targets.has(o.key) ? 25 : p.phases[oi]!, ui, oi })))
    .sort((a, b) => a.phase - b.phase || a.ui - b.ui || a.oi - b.oi)
    .map(({ op, from }) => ({ op, from }));
}
