import type { PampasBoardField, PampasSechuraFieldType } from "@codefox/shared/contracts/pampas-sechura.ts";

/** No server imports: the dialog reads this table too. */

/** A question, as the matcher needs it. */
export interface MatchQuestion { key: string; label: string; type?: string }

/** A destination's matches: board field key to question key, and the question that names the record. */
export interface SechuraMatches { mapping: Record<string, string>; titleFieldKey?: string }

const NO_ANSWER = new Set(["statement", "section"]);
/** Kept as files, never as words. */
const FILES = new Set(["file_upload", "signature"]);

const FILLS: Record<PampasSechuraFieldType, (questionType: string) => boolean> = {
  text: (t) => !FILES.has(t),
  long_text: (t) => !FILES.has(t),
  email: (t) => t === "email",
  phone: (t) => t === "phone",
  url: (t) => t === "url",
  number: (t) => t === "number" || t === "rating" || t === "opinion_scale",
  rating: (t) => t === "rating" || t === "opinion_scale" || t === "number",
  status: (t) => t === "select" || t === "picture_choice" || t === "short_text",
  select: (t) => t === "select" || t === "picture_choice" || t === "yes_no" || t === "short_text",
  multi_select: (t) => t === "multi_select" || t === "select" || t === "picture_choice" || t === "ranking",
  tags: (t) => t === "multi_select" || t === "select" || t === "picture_choice" || t === "ranking",
  checkbox: (t) => t === "yes_no",
  date: (t) => t === "date",
  file: (t) => t === "file_upload",
};

/** Whether an answer to a question of this type can fill a board field of that type. */
export function questionFills(fieldType: PampasSechuraFieldType, questionType: string | undefined): boolean {
  return !!questionType && !NO_ANSWER.has(questionType) && FILLS[fieldType](questionType);
}

/** A question that can name the record: one line of words. */
export const canTitle = (questionType: string | undefined): boolean =>
  !!questionType && !NO_ANSWER.has(questionType) && !FILES.has(questionType) && questionType !== "long_text" && questionType !== "matrix" && questionType !== "address";

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Kinds of field where one fitting question is the match even when the two are named differently. */
const BY_KIND = new Set<PampasSechuraFieldType>(["email", "phone", "url", "date", "file", "long_text"]);

export function autoMatch(fields: readonly PampasBoardField[], questions: readonly MatchQuestion[]): SechuraMatches {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  const take = (field: PampasBoardField, q: MatchQuestion | undefined) => {
    if (!q) return;
    mapping[field.key] = q.key;
    used.add(q.key);
  };
  for (const f of fields) {
    const names = new Set([norm(f.name), norm(f.key)]);
    take(f, questions.find((q) => !used.has(q.key) && questionFills(f.type, q.type) && (names.has(norm(q.label)) || names.has(norm(q.key)))));
  }
  for (const f of fields) {
    if (mapping[f.key] || !BY_KIND.has(f.type)) continue;
    const exact = f.type === "long_text" ? "long_text" : null;
    const fitting = questions.filter((q) => !used.has(q.key) && (exact ? q.type === exact : questionFills(f.type, q.type)));
    const alone = fields.filter((x) => x.type === f.type && !mapping[x.key]).length === 1;
    if (fitting.length === 1 && alone) take(f, fitting[0]);
  }
  const titles = questions.filter((q) => canTitle(q.type));
  const title = titles.find((q) => /(^|[^a-z])(name|title|subject)([^a-z]|$)/i.test(`${q.label} ${q.key.replace(/_/g, " ")}`)) ?? titles[0];
  return { mapping, ...(title ? { titleFieldKey: title.key } : {}) };
}

/** What stops these matches from being saved, as a code `humanError` words, or null. */
export function matchProblem(fields: readonly PampasBoardField[], questions: readonly MatchQuestion[], m: SechuraMatches): "sechura_mapping" | "sechura_required_unmapped" | null {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  for (const [fieldKey, questionKey] of Object.entries(m.mapping)) {
    const field = fields.find((f) => f.key === fieldKey);
    if (!field || !questionFills(field.type, byKey.get(questionKey)?.type)) return "sechura_mapping";
  }
  if (m.titleFieldKey !== undefined && !canTitle(byKey.get(m.titleFieldKey)?.type)) return "sechura_mapping";
  return fields.some((f) => f.required && !m.mapping[f.key]) ? "sechura_required_unmapped" : null;
}
