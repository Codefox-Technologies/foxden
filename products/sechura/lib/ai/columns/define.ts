import { createHash } from "node:crypto";
import { DomainError } from "@/lib/core/errors";
import { isComputed, validateFieldOptions } from "@/lib/core/fields/registry";
import type { ComputedResult, FieldDef, FieldOptions, FieldTypeKey, ObjectTypeDef } from "@/lib/core/types";
import {
  AI_COLUMN_TASKS, AI_EXTRACT_TYPES, AI_TIERS, DEFAULT_TIER,
  type AiColumnOptions, type AiColumnTask, type AiExtractType, type AiTier,
} from "../contract";

/**
 * Inputs may be lookups, rollups, formulas and other AI columns: their source sets merge into each
 * value's, so provenance is transitive. A link is not an input (it reads other records): read a lookup
 * across it instead.
 * `instruction` goes in the system prompt, so only an admin (or a private board's owner) sets it.
 */

export const AI_INPUTS_MAX = 20;
export const AI_LABELS_MIN = 2;
export const AI_LABELS_MAX = 50;
export const AI_INSTRUCTION_MAX = 2_000;
export const SUMMARY_MAX_CHARS = 2_000;
export const EXTRACT_TEXT_MAX_CHARS = 2_000;
/** Bumped whenever a prompt, an output schema or the data layout changes: every value records it. */
export const AI_PROMPT_TEMPLATE = "ac.1";

/** Field types an AI column can't read (no value on the record itself). */
const NOT_INPUT: ReadonlySet<FieldTypeKey> = new Set<FieldTypeKey>(["link", "dependency", "file", "signature", "button", "time_tracking"]);

const invalid = (m: string, d?: Record<string, unknown>) => new DomainError("validation", m, d);

export function aiResultType(task: AiColumnTask, extract: AiExtractType | undefined): ComputedResult {
  switch (task) {
    case "summarise": return "text";
    case "classify": return "label";
    case "suggest_assignee": return "person";
    case "extract":
      switch (extract) {
        case "number": return "number";
        case "date": return "date";
        case "label": return "label";
        default: return "text";
      }
  }
}

export function aiInputAllowed(f: Pick<FieldDef, "type" | "options">): boolean {
  if (NOT_INPUT.has(f.type)) return false;
  return true;
}

const fieldOf = (defs: ObjectTypeDef, ref: unknown) =>
  typeof ref === "string" ? defs.fields.find((f) => (f.id === ref || f.key === ref) && !f.archivedAt) : undefined;

/**
 * `raw` is the field's options as a change set or the app sends them. `selfId` is the field being changed:
 * an edit can't read itself.
 */
export function resolveAiColumnOptions(defs: ObjectTypeDef, raw: unknown, mintId: () => string, selfId?: string): FieldOptions {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o !== "object" || Array.isArray(o)) throw invalid("Field options must be an object.");
  const ai = o.ai as Partial<AiColumnOptions> | undefined;
  if (!ai || typeof ai !== "object") throw invalid("An AI column needs its task, inputs and instruction.", { field: "ai" });
  if (!AI_COLUMN_TASKS.includes(ai.task as AiColumnTask)) throw invalid(`An AI column's task is ${AI_COLUMN_TASKS.join(", ")}.`, { field: "ai.task" });
  const task = ai.task as AiColumnTask;

  const rawInputs = Array.isArray(ai.inputs) ? ai.inputs : [];
  if (!rawInputs.length || rawInputs.length > AI_INPUTS_MAX) throw invalid(`An AI column reads 1 to ${AI_INPUTS_MAX} fields.`, { field: "ai.inputs" });
  const inputs: string[] = [];
  for (const ref of rawInputs) {
    let id: string;
    if (ref === "title") id = "title";
    else {
      const f = fieldOf(defs, ref);
      if (!f) throw invalid(`"${String(ref)}" isn't a field of ${defs.name}.`, { field: "ai.inputs" });
      if (f.id === selfId) throw invalid("An AI column can't read itself.", { field: "ai.inputs", reason: "cycle" });
      if (!aiInputAllowed(f)) throw invalid(`${f.name} can't be read by an AI column${f.type === "link" ? ": add a lookup across it and read that" : ""}.`, { field: "ai.inputs" });
      id = f.id;
    }
    if (inputs.includes(id)) throw invalid("Each input is listed once.", { field: "ai.inputs" });
    inputs.push(id);
  }

  const instruction = typeof ai.instruction === "string" ? ai.instruction.trim() : "";
  if (!instruction || instruction.length > AI_INSTRUCTION_MAX) throw invalid(`An AI column needs an instruction (up to ${AI_INSTRUCTION_MAX.toLocaleString("en-GB")} characters).`, { field: "ai.instruction" });

  let extract: AiExtractType | undefined;
  if (task === "extract") {
    if (!AI_EXTRACT_TYPES.includes(ai.extract as AiExtractType)) throw invalid(`An extract column holds one of: ${AI_EXTRACT_TYPES.join(", ")}.`, { field: "ai.extract" });
    extract = ai.extract as AiExtractType;
  } else if (ai.extract !== undefined) throw invalid("Only an extract column has a value type.", { field: "ai.extract" });

  const tier: AiTier = ai.tier === undefined ? DEFAULT_TIER.column : ai.tier;
  if (!AI_TIERS.includes(tier)) throw invalid(`An AI column's tier is ${AI_TIERS.join(" or ")}.`, { field: "ai.tier" });

  const resultType = aiResultType(task, extract);
  const out: FieldOptions = { ai: { task, inputs, instruction, ...(extract ? { extract } : {}), ...(ai.tier !== undefined ? { tier } : {}) }, resultType };
  if (resultType === "label") {
    const v = validateFieldOptions("select", { choices: o.choices }, mintId);
    if (!v.ok) throw invalid(v.message, { field: "choices" });
    const live = (v.value.choices ?? []).filter((c) => !c.archived);
    if (live.length < AI_LABELS_MIN || live.length > AI_LABELS_MAX) throw invalid(`A classifying AI column needs ${AI_LABELS_MIN} to ${AI_LABELS_MAX} labels.`, { field: "choices" });
    out.choices = v.value.choices;
  } else if (Array.isArray(o.choices) && o.choices.length) {
    throw invalid("Only a classifying AI column has labels.", { field: "choices" });
  }
  return out;
}

export const aiTierOf = (f: Pick<FieldDef, "options">): AiTier => f.options.ai?.tier ?? DEFAULT_TIER.column;

/**
 * Stored with every value and part of the input hash, so a changed instruction, label or input recomputes.
 * A value whose version or tier differs from the column's now was made with an older set-up.
 */
export function aiPromptVersion(f: Pick<FieldDef, "options">): string {
  const ai = f.options.ai!;
  const labels = (f.options.choices ?? []).filter((c) => !c.archived).map((c) => [c.id, c.label]);
  const h = createHash("sha256").update(JSON.stringify([AI_PROMPT_TEMPLATE, ai.task, ai.instruction, ai.extract ?? null, labels, ai.inputs])).digest("hex");
  return `${AI_PROMPT_TEMPLATE}:${h.slice(0, 16)}`;
}

export const isAiColumn = (f: Pick<FieldDef, "type" | "options">): boolean => f.type === "ai" && !!f.options.ai;

/** The input fields of an AI column on `defs`, in declared order ("title" stays a string). */
export function aiInputFields(defs: ObjectTypeDef, f: Pick<FieldDef, "options">): Array<FieldDef | "title"> {
  return (f.options.ai?.inputs ?? []).flatMap((id): Array<FieldDef | "title"> => {
    if (id === "title") return ["title"];
    const x = defs.fields.find((d) => d.id === id && !d.archivedAt);
    return x ? [x] : [];
  });
}

export const computedInputs = (defs: ObjectTypeDef, f: Pick<FieldDef, "options">): FieldDef[] =>
  aiInputFields(defs, f).filter((x): x is FieldDef => x !== "title" && isComputed(x));
