import type { Condition } from "@/lib/core/query/ast";
import type { Id, PrincipalKind, Role } from "@/lib/core/types";
import type { WriteAction } from "../decision";

/**
 * A rule names an AUDIENCE. A subject is a role (`role:admin`, `role:member`, never extended), a staff
 * kind (`kind:guest`, `kind:agent`) or a bundle (`bundle:<id>`, members only). `appliesTo` null means
 * everyone; `except` takes people back out.
 * Never covered: the System actor, an automation's service principal, a public link's reader and clients.
 */
export type Subject = "role:admin" | "role:member" | "kind:guest" | "kind:agent" | `bundle:${string}`;

export interface Audience { appliesTo: Subject[] | null; except: Subject[] }

export type RuleAction = "read" | WriteAction;
export const WRITE_ACTIONS: readonly WriteAction[] = ["create", "update", "stage", "link", "comment", "archive", "restore", "move_board"];

export interface RecordRule {
  id: Id; key: string; kind: "record";
  objectTypeId: Id;
  /** One board of the type, or null for every board of it. */
  boardId: Id | null;
  actions: RuleAction[];
  /** An access predicate in stored form: own non-computed fields, board, bindings. */
  condition: Condition;
  audience: Audience;
}

export type FieldEffect = "hidden" | "read_only";
export interface FieldRule {
  id: Id; key: string; kind: "field";
  objectTypeId: Id;
  fieldId: Id;
  effect: FieldEffect;
  audience: Audience;
}

export type AccessRule = RecordRule | FieldRule;

/** What decides whether an audience covers someone: their kind, role and (members only) bundles. */
export interface PrincipalFacts { kind: PrincipalKind; role: Role | null; bundleIds: ReadonlySet<Id> }

/** Kinds a rule can ever apply to. */
export const COVERABLE: ReadonlySet<PrincipalKind> = new Set(["member", "guest", "agent"]);

export function matches(subject: Subject, p: PrincipalFacts): boolean {
  switch (subject) {
    case "role:admin": return p.kind === "member" && p.role === "admin";
    case "role:member": return p.kind === "member" && p.role !== "admin";
    case "kind:guest": return p.kind === "guest";
    case "kind:agent": return p.kind === "agent";
    default: return subject.startsWith("bundle:") && p.kind === "member" && p.bundleIds.has(subject.slice(7));
  }
}

export function covers(a: Audience, p: PrincipalFacts): boolean {
  if (!COVERABLE.has(p.kind)) return false;
  if (a.appliesTo !== null && !a.appliesTo.some((s) => matches(s, p))) return false;
  return !a.except.some((s) => matches(s, p));
}

/**
 * Whether audience `a` is contained in `b` for EVERY possible principal, in whichever bundle now or later.
 * Decided over every combination of kinds and roles with membership of each bundle either names.
 */
export function audienceWithin(a: Audience[], b: Audience[]): boolean {
  const bundles = new Set<string>();
  for (const x of [...a, ...b]) for (const s of [...(x.appliesTo ?? []), ...x.except]) if (s.startsWith("bundle:")) bundles.add(s.slice(7));
  // 2^12 member cases is far beyond any real configuration; past it, "not provably within" (fail closed).
  if (bundles.size > 12) return false;
  const list = [...bundles];
  const base: Array<Pick<PrincipalFacts, "kind" | "role">> = [
    { kind: "member", role: "admin" }, { kind: "member", role: "member" }, { kind: "guest", role: null }, { kind: "agent", role: null },
  ];
  const anyOf = (xs: Audience[], p: PrincipalFacts) => xs.some((x) => covers(x, p));
  for (const k of base) {
    const subsets = k.kind === "member" ? 1 << list.length : 1;
    for (let m = 0; m < subsets; m++) {
      const p: PrincipalFacts = { ...k, bundleIds: new Set(list.filter((_, i) => m & (1 << i))) };
      if (anyOf(a, p) && !anyOf(b, p)) return false;
    }
  }
  return true;
}
