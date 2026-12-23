import type { BuilderField } from "@/lib/automations/view/builder";
import { keyFromName, newAction, type Draft, type Json } from "@/lib/ui/automations";

/**
 * A recipe only fills the builder; it is reviewed and turned on like any automation. Words in `when` and
 * `then` are drawn as the builder's tokens.
 */
export type Recipe = {
  id: string;
  words: Array<string | { when: string } | { then: string }>;
  trigger: (fields: BuilderField[]) => Json;
  actions: string[];
  icons: [TriggerIcon, ActionIcon];
};
export type TriggerIcon = "created" | "stage" | "idle" | "date" | "approval" | "sla";
export type ActionIcon = "notify" | "stage" | "checklist" | "assign";

const dateField = (fields: BuilderField[]) => fields.find((f) => f.type === "date" || f.type === "datetime")?.key ?? "";

export const RECIPES: Recipe[] = [
  { id: "created-notify", words: ["When a record ", { when: "is created" }, ", ", { then: "notify" }, " the person in charge"], trigger: () => ({ kind: "record.created" }), actions: ["notify"], icons: ["created", "notify"] },
  { id: "stage-notify", words: ["When a record ", { when: "moves stage" }, ", ", { then: "notify" }, " someone"], trigger: () => ({ kind: "record.stage_changed" }), actions: ["notify"], icons: ["stage", "notify"] },
  { id: "idle-notify", words: ["When a record ", { when: "has had no changes for 3 days" }, ", ", { then: "remind" }, " the person in charge"], trigger: () => ({ kind: "record.idle", for: { amount: 3, unit: "days" } }), actions: ["notify"], icons: ["idle", "notify"] },
  { id: "date-stage", words: ["When ", { when: "a date arrives" }, ", ", { then: "move the record" }, " to a stage"], trigger: (f) => ({ kind: "date.reached", field: dateField(f) }), actions: ["move_stage"], icons: ["date", "stage"] },
  { id: "created-assign", words: ["When a record ", { when: "is created" }, ", ", { then: "assign" }, " someone to it"], trigger: () => ({ kind: "record.created" }), actions: ["assign"], icons: ["created", "assign"] },
  { id: "created-checklist", words: ["When a record ", { when: "is created" }, ", ", { then: "add a checklist" }], trigger: () => ({ kind: "record.created" }), actions: ["create_checklist"], icons: ["created", "checklist"] },
  { id: "approval-stage", words: ["When ", { when: "an approval is resolved" }, ", ", { then: "move the record" }, " to a stage"], trigger: () => ({ kind: "approval.resolved", outcome: "approved" }), actions: ["move_stage"], icons: ["approval", "stage"] },
  { id: "sla-notify", words: ["When ", { when: "an SLA is close to breaching" }, ", ", { then: "notify" }, " someone"], trigger: () => ({ kind: "sla.warning" }), actions: ["notify"], icons: ["sla", "notify"] },
];

export const recipeText = (r: Recipe) => r.words.map((w) => (typeof w === "string" ? w : "when" in w ? w.when : w.then)).join("");

export function recipeDraft(r: Recipe, objectType: string, fields: BuilderField[]): Draft {
  const name = recipeText(r);
  return {
    mode: "create", key: keyFromName(name), name, objectType, boards: [],
    trigger: r.trigger(fields), match: "all", conditions: [], customCondition: null,
    actions: r.actions.map((k) => newAction(k, fields)),
  };
}
