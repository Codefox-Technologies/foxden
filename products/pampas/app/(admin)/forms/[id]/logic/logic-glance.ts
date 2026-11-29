import type { Action, Condition, ConditionGroup, FormDefinition } from "@codefoxai/pampas-core";

export type ActionKind = Action["action"];

export type LogicGlance = {
  /** How many actions of each kind the rules take, in the order the editor offers them. */
  actions: Array<{ kind: ActionKind; count: number }>;
  /** The questions the rules read or change, in form order. */
  questions: Array<{ id: string; label: string; read: boolean; changed: boolean }>;
  /** Variables the rules calculate. */
  variables: string[];
  /** Hidden fields the rules read. */
  hidden: string[];
};

const KINDS: ActionKind[] = ["show", "hide", "require", "jump", "calculate"];

function sources(group: ConditionGroup, into: Set<string>): Set<string> {
  for (const member of "all" in group ? group.all : group.any) {
    if ("all" in member || "any" in member) sources(member, into);
    else into.add((member as Condition).source);
  }
  return into;
}

/** What the Logic page's side column says about a rule set: read straight off the definition, so it moves as rules are edited. */
export function logicGlance(def: FormDefinition): LogicGlance {
  const counts = new Map<ActionKind, number>();
  const read = new Set<string>();
  const changed = new Set<string>();
  const variables = new Set<string>();
  for (const rule of def.logic) {
    sources(rule.when, read);
    for (const action of rule.then) {
      counts.set(action.action, (counts.get(action.action) ?? 0) + 1);
      if (action.action === "show" || action.action === "hide" || action.action === "require") changed.add(action.fieldId);
      if (action.action === "calculate") {
        variables.add(action.variable);
        if ("field" in action.operand) read.add(`field:${action.operand.field}`);
      }
    }
  }
  return {
    actions: KINDS.map((kind) => ({ kind, count: counts.get(kind) ?? 0 })).filter((item) => item.count > 0),
    questions: def.fields
      .filter((field) => read.has(`field:${field.id}`) || changed.has(field.id))
      .map((field) => ({ id: field.id, label: field.label, read: read.has(`field:${field.id}`), changed: changed.has(field.id) })),
    variables: [...variables],
    hidden: [...read].filter((source) => source.startsWith("hidden:")).map((source) => source.slice("hidden:".length)),
  };
}
