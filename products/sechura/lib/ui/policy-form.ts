import type { Condition } from "@/lib/core/query/ast";
import { composeRules, parseRules, type RuleSet } from "./filter-rules";
import { fieldKey } from "./keys";

/**
 * Pure. A stored definition read into the form and saved untouched must come back the same. The form never
 * decides what a policy may say: `check` only mirrors resolvePolicy's refusals so they show in place
 * before a save.
 */

export type ApproverKind = "required" | "optional" | "comment_only";
export type Target =
  | { by: "user"; principal: string }
  | { by: "team"; team: string }
  | { by: "role"; role: "admin" | "member" }
  | { by: "person_field"; field: string }
  | { by: "linked_person_field"; link: string; field: string };
export type Approver = (Target | { by: "client" } | { by: "email"; address: string }) & { kind: ApproverKind };
export interface Duration { amount: number; unit: "minutes" | "hours" | "days" }

export interface StepDraft {
  /** For React lists; a new step's key is made from its name when saved. */
  uid: string;
  key: string;
  name: string;
  approvers: Approver[];
  min: number;
  ordering: "parallel" | "sequential";
  /** null: always. */
  condition: RuleSet | null;
}
export interface PolicyDraft {
  key: string;
  name: string;
  objectType: string;
  steps: StepDraft[];
  /** Edits to these restart the approval; null: every stored field but status and calculated ones. */
  relevantFields: string[] | null;
  requesterField: string;
  timeout: Duration;
  remindAfter: Duration;
  escalateAfter: Duration;
  escalateTo: Target[];
  agentVoters: string[];
}

let seq = 0;
const uid = () => `s${Date.now().toString(36)}${(++seq).toString(36)}`;

export const DURATION_MS: Record<Duration["unit"], number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const ms = (d: Duration) => d.amount * DURATION_MS[d.unit];

export function newStep(name = ""): StepDraft {
  return { uid: uid(), key: "", name, approvers: [], min: 1, ordering: "parallel", condition: null };
}

/** One step asking the admins, a day to remind, three to escalate, five to time out. */
export function blankDraft(objectType: string): PolicyDraft {
  return {
    key: "", name: "", objectType,
    steps: [{ ...newStep("Approval"), approvers: [{ by: "role", role: "admin", kind: "required" }] }],
    relevantFields: null, requesterField: "",
    timeout: { amount: 5, unit: "days" }, remindAfter: { amount: 1, unit: "days" }, escalateAfter: { amount: 3, unit: "days" },
    escalateTo: [{ by: "role", role: "admin" }], agentVoters: [],
  };
}

type Stored = {
  steps?: Array<{ key: string; name?: string; approvers: Approver[]; min?: number; ordering?: "parallel" | "sequential"; condition?: Condition }>;
  relevantFields?: string[]; requesterField?: string;
  timeout: Duration; remindAfter: Duration; escalateAfter: Duration; escalateTo: Target[]; agentVoters?: string[];
};

export function draftOf(p: { key: string; name: string; objectType: string; definition: unknown }): PolicyDraft {
  const d = p.definition as Stored;
  return {
    key: p.key, name: p.name, objectType: p.objectType,
    steps: (d.steps ?? []).map((s) => ({
      uid: uid(), key: s.key, name: s.name ?? s.key, approvers: s.approvers.map((a) => ({ ...a, kind: a.kind ?? "required" })),
      min: s.min ?? 1, ordering: s.ordering ?? "parallel", condition: s.condition ? parseRules(s.condition) : null,
    })),
    relevantFields: d.relevantFields ?? null, requesterField: d.requesterField ?? "",
    timeout: d.timeout, remindAfter: d.remindAfter, escalateAfter: d.escalateAfter,
    escalateTo: d.escalateTo ?? [], agentVoters: d.agentVoters ?? [],
  };
}

/** Kept for existing steps, made from the name for new ones. */
function stepKeys(steps: readonly StepDraft[]): string[] {
  const taken = steps.filter((s) => s.key).map((s) => s.key);
  return steps.map((s) => {
    if (s.key) return s.key;
    const k = fieldKey(s.name.trim() || "step", taken);
    taken.push(k);
    return k;
  });
}

export function definitionOf(d: PolicyDraft): Record<string, unknown> {
  const keys = stepKeys(d.steps);
  return {
    steps: d.steps.map((s, i) => {
      const condition = s.condition ? composeRules(s.condition) : null;
      return { key: keys[i], name: s.name.trim() || keys[i], approvers: s.approvers, min: s.min, ordering: s.ordering, ...(condition ? { condition } : {}) };
    }),
    ...(d.relevantFields ? { relevantFields: d.relevantFields } : {}),
    ...(d.requesterField ? { requesterField: d.requesterField } : {}),
    timeout: d.timeout, remindAfter: d.remindAfter, escalateAfter: d.escalateAfter,
    escalateTo: d.escalateTo, agentVoters: d.agentVoters,
  };
}

export const policyKey = (name: string, taken: readonly string[]) => fieldKey(name.trim() || "policy", [...taken]);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** By anchor ("name", "steps.0.approvers", "steps.1.approvers.2", "remindAfter"). */
export function check(d: PolicyDraft, opts: { creating: boolean }): Record<string, string> {
  const out: Record<string, string> = {};
  if (!d.name.trim()) out.name = "Give the policy a name.";
  if (opts.creating && d.key && !/^[a-z][a-z0-9_]{0,62}$/.test(d.key)) out.key = "A key is lower-case letters, digits and underscores, starting with a letter.";
  if (!d.steps.length) out.steps = "A policy needs at least one step.";
  d.steps.forEach((s, i) => {
    if (!s.approvers.length) out[`steps.${i}.approvers`] = "Add who approves this step.";
    else if (!s.approvers.some((a) => a.kind === "required")) out[`steps.${i}.approvers`] = "Each step needs at least one required approver.";
    s.approvers.forEach((a, j) => {
      if (a.by === "email" && !EMAIL.test(a.address.trim())) out[`steps.${i}.approvers.${j}`] = "That isn't an email address.";
    });
    if (!Number.isInteger(s.min) || s.min < 1 || s.min > 50) out[`steps.${i}.min`] = "Between 1 and 50.";
  });
  for (const k of ["timeout", "remindAfter", "escalateAfter"] as const) {
    if (!Number.isInteger(d[k].amount) || d[k].amount < 1 || d[k].amount > 10_000) out[k] = "A whole number from 1.";
  }
  if (!out.remindAfter && !out.timeout && ms(d.remindAfter) >= ms(d.timeout)) out.remindAfter = "The reminder must come before the timeout.";
  if (!out.escalateAfter && !out.timeout && ms(d.escalateAfter) >= ms(d.timeout)) out.escalateAfter = "Escalation must come before the timeout.";
  if (!d.escalateTo.length) out.escalateTo = "Say who an approval escalates to.";
  return out;
}

/**
 * The part of the refusal's path after `definition` ("steps.1.approvers.0"), or the operation's own field
 * ("name").
 */
export function anchorOf(path: ReadonlyArray<string | number>): string | null {
  const i = path.indexOf("definition");
  if (i < 0) {
    const f = path.find((x) => typeof x === "string" && x !== "operations");
    return typeof f === "string" ? f : null;
  }
  const rest = path.slice(i + 1);
  if (!rest.length) return "definition";
  if (rest[0] === "steps" && typeof rest[1] === "number") {
    // A schema issue deep in an approver or a condition belongs to that approver or condition.
    if (rest[2] === "approvers" && typeof rest[3] === "number") return rest.slice(0, 4).join(".");
    return rest.slice(0, rest[2] === undefined ? 2 : 3).join(".");
  }
  return rest.slice(0, typeof rest[1] === "number" ? 2 : 1).join(".");
}
