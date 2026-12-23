import { cleanText, type AiStepTask } from "@/lib/ai/contract";
import { STEP_TEXT_MAX_CHARS, textMax, type StepTarget } from "./schemas";
export { stepOutput, type StepTarget } from "./schemas";
import type { AiStepActionT } from "@/lib/automations/contract";

/**
 * Pure: publish and the engine's adapter share one definition.
 * The instruction may not hold an expression (publish refuses `{{`), so no record value ever reaches the
 * system prompt; inputs travel only as wrapped data.
 * The answer is outside data: never configuration, never re-read as an expression.
 */

/** At most this much of an answer is kept (UTF-8). */
export const STEP_TEXT_MAX_BYTES = 8_192;
const SUBJECT_MAX = 200;

/** The keys a later step may read of an ai_step's answer. */
export const AI_STEP_KEYS = ["text", "value", "subject"] as const;

/** The record's latest updates as one input (whole, never inside other text). */
export const UPDATES_INPUT = "{{updates.recent}}";
export const UPDATES_MAX = 20;
export const UPDATE_TEXT_MAX = 2_000;

/**
 * Never an email or URL field: model output is never a recipient or a link, and later sends read those
 * fields as addresses.
 */
export const TARGET_TYPES: Readonly<Record<AiStepTask, readonly string[]>> = {
  summarise: ["text", "long_text"],
  draft: ["text", "long_text"],
  classify: ["select"],
  extract: ["text", "long_text", "number", "currency", "percent", "date", "phone"],
};

export interface StepAnswer {
  /** The answer as text (a label, a number, a date, or the drafted words). */
  text: string;
  /** The typed value written to a field (a number for a number field; the label; null when extract found none). */
  value: string | number | null;
  /** An email draft's subject. */
  subject?: string;
}

const TASK_WORDS: Record<AiStepTask, string> = {
  summarise: "summarise the data",
  classify: "classify the data with exactly one of the allowed labels",
  extract: "extract one value from the data",
  draft: "draft text from the data",
};

function targetWords(t: StepTarget): string {
  switch (t.kind) {
    case "comment": return "Your answer is posted on the record as an internal comment marked as an AI draft, for the team to read and act on.";
    case "email": return "Your answer is an email draft that a person reads, may edit, and sends themselves: give it a short subject and a plain-text body. Never invent addresses, links, prices or promises.";
    case "field": {
      if (t.labels) return `Your answer is written into the field "${t.name}": exactly one of ${t.labels.map((l) => `"${l}"`).join(", ")}.`;
      if (t.type === "date") return `Your answer is written into the date field "${t.name}" as YYYY-MM-DD, or null when the data holds no such date.`;
      if (t.type === "number" || t.type === "currency" || t.type === "percent") return `Your answer is written into the number field "${t.name}", or null when the data holds no such number.`;
      if (t.type === "phone") return `Your answer is written into the phone field "${t.name}", or null when the data holds no phone number.`;
      return `Your answer is written into the text field "${t.name}" (at most ${t.maxChars} characters).`;
    }
  }
}

/** The system prompt: code and configuration only (callModel appends DATA_RULE). */
export function stepSystem(step: Pick<AiStepActionT, "task" | "instruction">, target: StepTarget): string {
  return [
    "You are one step of an automation in Sechura Work, a work-management app.",
    `Your task: ${TASK_WORDS[step.task]}.`,
    targetWords(target),
    `The workspace's instruction for this step: ${step.instruction}`,
    "Answer with JSON only, as the schema says. Write plain text: no HTML, no Markdown links, no images.",
  ].join("\n");
}

/** A mention token (`<@id>`): model output never mentions, so never notifies, anyone. */
const MENTION = /<@[^>\s]{0,64}>/g;

/** Model text as kept: controls stripped, mention tokens neutralised, trimmed, cut to `maxBytes` (UTF-8). */
export function cleanStepText(s: string, maxBytes = STEP_TEXT_MAX_BYTES): string {
  let t = cleanText(s, STEP_TEXT_MAX_CHARS).text.replace(MENTION, "@(mention removed)").trim();
  const enc = new TextEncoder();
  if (enc.encode(t).length <= maxBytes) return t;
  let bytes = 0;
  let out = "";
  for (const ch of t) {
    const n = enc.encode(ch).length;
    if (bytes + n > maxBytes - 3) break;
    bytes += n;
    out += ch;
  }
  t = `${out.trimEnd()}...`;
  return t;
}

/** The validated answer as the step keeps it. */
export function stepAnswer(step: Pick<AiStepActionT, "task">, target: StepTarget, raw: Record<string, unknown>): StepAnswer {
  if (target.kind === "email") {
    const subject = cleanStepText(String(raw.subject ?? "")).replace(/\s+/g, " ").slice(0, SUBJECT_MAX);
    const body = cleanStepText(String(raw.body ?? ""));
    return { text: body, value: body, subject };
  }
  if ("label" in raw) return { text: String(raw.label), value: String(raw.label) };
  if ("value" in raw) {
    const v = raw.value;
    if (v === null || v === undefined) return { text: "", value: null };
    if (typeof v === "number") return { text: String(v), value: v };
    const s = cleanStepText(String(v), Math.min(STEP_TEXT_MAX_BYTES, textMax(target) * 4));
    return { text: s, value: s };
  }
  const s = cleanStepText(String(raw.text ?? ""));
  const cut = target.kind === "field" ? [...s].slice(0, textMax(target)).join("") : s;
  return { text: cut, value: cut };
}

const WHOLE = /^\{\{\s*([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*){1,2})\s*\}\}$/;

/** An input's data label: its path when it is one placeholder (`record.description`), else `input.<n>`. */
export function inputLabel(input: string, index: number): string {
  const m = WHOLE.exec(input.trim());
  return m ? m[1]! : `input.${index + 1}`;
}

export function wholePath(input: string): string | null {
  return WHOLE.exec(input.trim())?.[1] ?? null;
}
