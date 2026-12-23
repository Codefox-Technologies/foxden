import { classifyOp, isMachineForbidden, type Risk } from "@/lib/changesets/classify";
import type { ConfigOp } from "@/lib/changesets/ops";
import type { PlannedUnit } from "@/lib/config/plan";
import type { FieldDef } from "@/lib/core/types";

/**
 * The whole rule for what applies on its own: every operation additive-safe by the ordinary classifier
 * (never by anything the template says), none machine-forbidden, no conflict, something can apply it, and
 * the install's switch is on. Pure. applyProposal classifies again and applies without approval only when
 * the whole set is additive-safe (fail closed).
 */

export interface ClassifiedUnit extends PlannedUnit {
  risks: Risk[];
  machineForbidden: boolean;
}

/** As the workspace has it now: choices decide removals. */
export type FieldLookup = (objectType: string, key: string) => FieldDef | undefined;

export function classifyUnit(p: PlannedUnit, fieldOf: FieldLookup): ClassifiedUnit {
  const risks = p.ops.map((op: ConfigOp) => {
    const field = op.op === "update_field" || op.op === "convert_field" || op.op === "archive_field" ? fieldOf(op.objectType, op.key) : undefined;
    return classifyOp(op, { field });
  });
  return { ...p, risks, machineForbidden: p.ops.some(isMachineForbidden) };
}

/** The rule: may this unit apply with nobody approving it? */
export function autoApplicable(u: ClassifiedUnit, autoApply: boolean): boolean {
  return autoApply
    && u.unit.conflict === null
    && u.unsupported === null
    && u.ops.length > 0
    && !u.machineForbidden
    && u.risks.length === u.ops.length
    && u.risks.every((r) => r === "additive_safe");
}

export interface Partition {
  auto: ClassifiedUnit[];
  proposed: ClassifiedUnit[];
  /** Kept in the ledger until the template changes them. */
  unsupported: ClassifiedUnit[];
  /** And the template hasn't changed them since: not proposed again. */
  rejected: ClassifiedUnit[];
}

export function partition(units: readonly ClassifiedUnit[], o: { autoApply: boolean; rejected: ReadonlySet<string> }): Partition {
  const out: Partition = { auto: [], proposed: [], unsupported: [], rejected: [] };
  for (const u of units) {
    if (o.rejected.has(u.unit.signature)) out.rejected.push(u);
    else if (u.unsupported !== null) out.unsupported.push(u);
    else if (autoApplicable(u, o.autoApply)) out.auto.push(u);
    else out.proposed.push(u);
  }
  return out;
}

/**
 * A unit waits when it names, as a JSON value, a key a waiting unit creates; found in one pass, since each
 * would otherwise fail at preview one at a time. This only ever moves units from `auto` to the proposal,
 * never the reverse, so a false match only sends one more change to people. install.ts's per-unit fallback
 * stays for anything this misses.
 */
type Made = { kind: "field" | "stage"; type: string; key: string } | { kind: "entity"; key: string };

function madeBy(u: PlannedUnit): Made[] {
  return u.ops.flatMap((op): Made[] => {
    switch (op.op) {
      case "create_field": return [{ kind: "field", type: op.objectType, key: op.key }];
      case "create_stage": return [{ kind: "stage", type: op.objectType, key: op.key }];
      default: {
        const k = (op as { key?: unknown }).key;
        return op.op.startsWith("create_") && typeof k === "string" ? [{ kind: "entity", key: k }] : [];
      }
    }
  });
}

/** A JSON string value, not a property name. */
function namesValue(text: string, key: string): boolean {
  if (text.includes(`{${key}}`)) return true;
  const needle = JSON.stringify(key);
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) if (text[i + needle.length] !== ":") return true;
  return false;
}

export function holdDependents<U extends PlannedUnit>(auto: readonly U[], proposed: readonly PlannedUnit[]): { auto: U[]; held: U[] } {
  // Where its operations say; a view and a dashboard's widgets through the boards the plan makes.
  const boardType = new Map<string, string>();
  const links = new Map<string, string>();
  for (const u of [...auto, ...proposed]) for (const op of u.ops) {
    if (op.op === "create_board") boardType.set(op.key, op.objectType);
    else if (op.op === "create_field" && op.options?.target) links.set(`${op.objectType}/${op.key}`, op.options.target);
  }
  const typesOf = (u: PlannedUnit): Set<string> | null => {
    const out = new Set<string>();
    for (const op of u.ops) {
      const o = op as { objectType?: unknown; board?: unknown };
      // A lookup or rollup also reads a field of the type its link points at.
      if (op.op === "create_field" && op.options?.sourceField) {
        const at = op.options.sourceType ?? links.get(`${op.objectType}/${op.options.via}`);
        if (!at) return null;
        out.add(at);
      }
      if (typeof o.objectType === "string") out.add(o.objectType);
      else if (typeof o.board === "string" && boardType.has(o.board)) out.add(boardType.get(o.board)!);
      else if (op.op === "create_dashboard") return null;
      else if (typeof o.board === "string") return null;
    }
    return out;
  };
  let keep = [...auto];
  const held: U[] = [];
  let waiting: Made[] = proposed.flatMap(madeBy);
  for (;;) {
    const moving = keep.filter((u) => {
      const text = JSON.stringify(u.ops);
      const types = typesOf(u);
      return waiting.some((m) => (m.kind === "entity" || !types || types.has(m.type)) && namesValue(text, m.key)
        // A unit never waits on what it makes itself.
        && !madeBy(u).some((x) => x.kind === m.kind && x.key === m.key && (x.kind === "entity" || m.kind === "entity" || x.type === m.type)));
    });
    if (!moving.length) return { auto: keep, held };
    held.push(...moving);
    keep = keep.filter((u) => !moving.includes(u));
    waiting = [...waiting, ...moving.flatMap(madeBy)];
  }
}
