import { DomainError } from "@/lib/core/errors";
import type { Condition, Value } from "@/lib/core/query/ast";
import { validateCondition, type TypeDefsLookup } from "@/lib/core/query/compile";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import type { ObjectTypeDef } from "@/lib/core/types";

/**
 * The projection is written once per account, when a record changes, so an exposure predicate may use only
 * what is the same for every contact and doesn't move with the clock: the record's own plain fields, its
 * board and its account. `me`, `my_teams`, `today`, `now`, `parent`, links and computed fields are refused
 * when the rule is saved.
 */
export function exposureProblem(c: Condition, defs?: ObjectTypeDef): string | null {
  const isBinding = (v: unknown): v is { binding: string } => typeof v === "object" && v !== null && "binding" in v;
  const walk = (x: Condition): string | null => {
    if (!x || typeof x !== "object") return "A condition must be an object.";
    if ("all" in x) { for (const y of x.all) { const p = walk(y); if (p) return p; } return null; }
    if ("any" in x) { for (const y of x.any) { const p = walk(y); if (p) return p; } return null; }
    if ("not" in x) return walk(x.not);
    if ("linked" in x) return "Portal rules can't look at linked records.";
    if ("event" in x) return "Portal rules can't use event conditions.";
    if (!("op" in x)) return "Unknown condition.";
    if ("attr" in x.left && x.left.attr === "parent") return "Portal rules can't use the parent: whether it shows depends on who is looking.";
    const left = x.left;
    if ("field" in left && defs) {
      const f = defs.fields.find((y) => y.key === left.field);
      if (f && fieldType(f.type).storage === "link") return `Portal rules can't look at links (${f.name}): only the record's own plain fields.`;
      if (f && isComputed(f)) return `Portal rules can't look at calculated fields (${f.name}): only the record's own plain fields.`;
    }
    const right = "right" in x ? (x as { right: Value | Value[] }).right : undefined;
    for (const v of Array.isArray(right) ? right : [right]) {
      if (isBinding(v))
        return `Portal rules can't use "${v.binding}": every contact at a customer sees the same records, and the portal copy can't follow the clock.`;
    }
    return null;
  };
  return walk(c);
}

/** Returns the stored (id) form. `{"all": []}` exposes every record of the board. */
export function validateExposure(raw: unknown, defs: ObjectTypeDef, lookup: TypeDefsLookup): Condition {
  let c: Condition;
  try {
    c = validateCondition(raw, defs, "access", lookup);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new DomainError("validation", `The portal rule doesn't work: ${message}`, { code: "invalid_exposure" });
  }
  const problem = exposureProblem(c, defs);
  if (problem) throw new DomainError("validation", problem, { code: "exposure_not_account_invariant" });
  return c;
}

/** A change to one of these fields rebuilds the board's copy. */
export function exposureFieldKeys(c: Condition | null): Set<string> {
  const out = new Set<string>();
  const walk = (x: Condition): void => {
    if (!x || typeof x !== "object") return;
    if ("all" in x) return x.all.forEach(walk);
    if ("any" in x) return x.any.forEach(walk);
    if ("not" in x) return walk(x.not);
    if ("left" in x && x.left && typeof x.left === "object" && "field" in x.left) out.add(x.left.field);
  };
  if (c) walk(c);
  return out;
}
