import type { FieldDef, FieldTypeKey } from "@/lib/core/types";
import type { AiColumnTask, AiExtractType, AiTier } from "@/lib/ai/contract";
import { fieldKey } from "./keys";

/**
 * It only composes: the server validates every definition (lib/ai/columns/define.ts) and decides who
 * applies it.
 */

export interface TaskInfo { task: AiColumnTask; label: string; hint: string; name: string; instruction: string; placeholder: string }

export const AI_TASKS: readonly TaskInfo[] = [
  { task: "summarise", label: "Summarise", hint: "A short summary of the record", name: "Summary",
    instruction: "Summarise this record in one or two sentences: what it is, and where it stands.",
    placeholder: "What should the summary say? e.g. the problem, who reported it, and the next step." },
  { task: "classify", label: "Categorise", hint: "One label from your own list", name: "Category",
    instruction: "Choose the label that best describes this record.",
    placeholder: "How should a record be sorted? e.g. by the kind of request it is." },
  { task: "extract", label: "Extract", hint: "Pull one value out of the text", name: "Extracted",
    instruction: "Find the value in the record's text. Leave it empty if it isn't there.",
    placeholder: "What should it find? e.g. the budget mentioned in the notes." },
  { task: "suggest_assignee", label: "Suggest an owner", hint: "Who on this board fits best", name: "Suggested owner",
    instruction: "Suggest the person best placed to take this on, from the people on this board.",
    placeholder: "What makes someone the right person? e.g. the site they cover." },
];
export const taskInfo = (t: AiColumnTask): TaskInfo => AI_TASKS.find((x) => x.task === t)!;

export const EXTRACT_TYPES: ReadonlyArray<{ value: AiExtractType; label: string }> = [
  { value: "text", label: "Text" }, { value: "number", label: "Number" }, { value: "date", label: "Date" },
  { value: "email", label: "Email" }, { value: "phone", label: "Phone" }, { value: "url", label: "Web address" },
  { value: "label", label: "Label" },
];

/** Must match lib/ai/columns/define.ts. */
const NOT_INPUT: readonly FieldTypeKey[] = ["link", "dependency", "file", "signature", "button", "time_tracking"];
export const readable = (f: Pick<FieldDef, "type" | "archivedAt">) => !f.archivedAt && !NOT_INPUT.includes(f.type);

/** In the order a new label takes them. */
export const LABEL_COLOURS = ["sky", "moss", "clay", "rose", "plum", "teal", "sand", "indigo", "grey"] as const;

export interface AiColumnDraft {
  task: AiColumnTask;
  name: string;
  inputs: string[];          // Keys, "title" too
  instruction: string;
  extract: AiExtractType;
  tier: AiTier;
  labels: Array<{ id?: string; label: string; colour: string }>;
}

export function newDraft(task: AiColumnTask, fields: readonly Pick<FieldDef, "key" | "type" | "archivedAt">[]): AiColumnDraft {
  const i = taskInfo(task);
  // What most columns read.
  const firstText = fields.find((f) => !f.archivedAt && f.type === "long_text") ?? fields.find((f) => !f.archivedAt && f.type === "text");
  return {
    task, name: i.name, inputs: ["title", ...(firstText ? [firstText.key] : [])], instruction: i.instruction,
    extract: "text", tier: "fast",
    labels: task === "classify" ? [{ label: "", colour: LABEL_COLOURS[0] }, { label: "", colour: LABEL_COLOURS[1] }] : [],
  };
}

export function draftFrom(f: FieldDef): AiColumnDraft {
  const ai = f.options.ai!;
  return {
    task: ai.task, name: f.name, instruction: ai.instruction, extract: ai.extract ?? "text", tier: ai.tier ?? "fast",
    inputs: ai.inputs, // Ids here; the drawer maps them to keys with the type's fields
    labels: (f.options.choices ?? []).filter((c) => !c.archived).map((c) => ({ id: c.id, label: c.label, colour: c.colour })),
  };
}

const usesLabels = (d: Pick<AiColumnDraft, "task" | "extract">) => d.task === "classify" || (d.task === "extract" && d.extract === "label");

/** Null when it can. */
export function draftProblem(d: AiColumnDraft): string | null {
  if (!d.name.trim()) return "Give the column a name.";
  if (!d.inputs.length) return "Choose at least one field for it to read.";
  if (d.inputs.length > 20) return "An AI column reads at most 20 fields.";
  if (!d.instruction.trim()) return "Say what the column is for.";
  if (usesLabels(d)) {
    const ls = d.labels.map((l) => l.label.trim()).filter(Boolean);
    if (ls.length < 2) return "Add at least two labels.";
    if (new Set(ls.map((l) => l.toLowerCase())).size !== ls.length) return "Each label is listed once.";
  }
  return null;
}

export function createAiColumnOp(objectType: string, takenKeys: string[], d: AiColumnDraft): { key: string; op: Record<string, unknown> } {
  const key = fieldKey(d.name || taskInfo(d.task).name, takenKeys);
  const labels = d.labels.filter((l) => l.label.trim()).map((l) => ({ label: l.label.trim(), colour: l.colour }));
  return {
    key,
    op: {
      op: "create_field", objectType, key, name: d.name.trim(), type: "ai",
      options: {
        ai: { task: d.task, inputs: d.inputs, instruction: d.instruction.trim(), ...(d.task === "extract" ? { extract: d.extract } : {}), ...(d.tier !== "fast" ? { tier: d.tier } : {}) },
        ...(usesLabels(d) ? { choices: labels } : {}),
      },
    },
  };
}

/** Only what changed. */
export function updateAiColumnOp(objectType: string, f: FieldDef, before: AiColumnDraft, d: AiColumnDraft): Record<string, unknown> | null {
  const set: Record<string, unknown> = {};
  const ai: Record<string, unknown> = {};
  if (d.name.trim() !== f.name) set.name = d.name.trim();
  if (d.instruction.trim() !== before.instruction) ai.instruction = d.instruction.trim();
  if (JSON.stringify(d.inputs) !== JSON.stringify(before.inputs)) ai.inputs = d.inputs;
  if (d.tier !== before.tier) ai.tier = d.tier;
  if (Object.keys(ai).length) set.ai = ai;
  if (usesLabels(d) && JSON.stringify(d.labels) !== JSON.stringify(before.labels))
    set.choices = d.labels.filter((l) => l.label.trim()).map((l) => ({ ...(l.id ? { id: l.id } : {}), label: l.label.trim(), colour: l.colour }));
  return Object.keys(set).length ? { op: "update_field", objectType, key: f.key, set } : null;
}

/** For the cell itself; the full reason is its tooltip. */
export function shortReason(code: string): string {
  switch (code) {
    case "rate_limited": return "Daily limit reached";
    case "ai_off": case "ai_disabled": return "AI is off";
    case "ai_destination_changed": return "AI needs switching on again";
    case "feature_disabled": return "AI columns are off";
    case "invalid_output": return "Couldn't read the answer";
    case "output_truncated": return "Answer too long";
    case "model_refused": return "The model declined";
    case "provider_refused": return "Refused by the AI provider";
    default: return "Couldn't compute";
  }
}
