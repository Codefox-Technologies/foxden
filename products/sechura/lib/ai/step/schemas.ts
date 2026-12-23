import { z } from "zod/v4";
import type { AiOutput } from "@/lib/ai/contract";
import type { AiStepActionT } from "@/lib/automations/contract";

/**
 * The zod schema is the contract, checked on every answer; limits are never left to the provider. Every
 * object is strict: the model can say what the answer is, never where it goes, who gets it, or what else
 * to do.
 */

/** Resolved at publish, and again by the adapter before the call. */
export type StepTarget =
  | { kind: "field"; type: string; name: string; maxChars: number; labels?: string[] }
  | { kind: "comment" }
  | { kind: "email" };

export const STEP_TEXT_MAX_CHARS = 8_000;
const SUBJECT_MAX = 200;

export const textMax = (t: StepTarget) => (t.kind === "field" ? Math.min(t.maxChars, STEP_TEXT_MAX_CHARS) : STEP_TEXT_MAX_CHARS);

export function stepOutput(step: Pick<AiStepActionT, "task">, target: StepTarget): AiOutput<Record<string, unknown>> {
  const text = z.string().min(1).max(textMax(target));
  if (target.kind === "email") {
    return { name: "email_draft", schema: z.object({ subject: z.string().min(1).max(SUBJECT_MAX), body: z.string().min(1).max(STEP_TEXT_MAX_CHARS) }).strict() };
  }
  if (target.kind === "field" && step.task === "classify") {
    const labels = target.labels ?? [];
    if (!labels.length) throw new Error("ai_step: a classify step needs the field's labels");
    return { name: "label", schema: z.object({ label: z.enum(labels as [string, ...string[]]) }).strict() };
  }
  if (target.kind === "field" && step.task === "extract") {
    const value = target.type === "number" || target.type === "currency" || target.type === "percent" ? z.number().finite()
      : target.type === "date" ? z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
      : target.type === "phone" ? z.string().regex(/^[+0-9 ().-]{3,40}$/)
      : text;
    return { name: "extracted", schema: z.object({ value: value.nullable() }).strict() };
  }
  return { name: "text", schema: z.object({ text }).strict() };
}

