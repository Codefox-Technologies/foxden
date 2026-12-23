import type { Field, FormDefinition, Answers, AnswerValue } from "./schema";
import { LIMITS, regexIsSafe } from "./limits";
import { isEmpty, type EvalResult } from "./engine";

export type AnswerErrorCode = "required_missing" | "hidden_field_answered" | "type_mismatch" | "too_short" | "too_long" | "pattern" | "out_of_range" | "date_range" | "too_few" | "too_many" | "invalid_email" | "invalid_url" | "invalid_phone" | "invalid_option" | "unknown_field";
export interface AnswerIssue { fieldId: string; code: AnswerErrorCode }

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// Day 0 of the next month is this month's last day, so 30 February fails, and 29 February outside a leap year.
function validDate(s: string): boolean { const m = DATE.exec(s); if (!m) return false; const y = +m[1], mo = +m[2], d = +m[3]; return mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate(); }
// Plausible length only: core is dependency-free, so the per-country rules (libphonenumber) stay in the
// renderer. E.164 allows at most 15 digits; below 8 nothing real is left once a country code is counted, and
// NANP (+1) is always 11.
function plausiblePhone(s: string): boolean {
  const compact = s.replace(/[\s().-]/g, "");
  if (!/^\+?\d{8,15}$/.test(compact)) return false;
  return !compact.startsWith("+1") || compact.length === 12;
}
function isOption(f: Field, v: string): boolean { return (f.options ?? []).some((o) => o.id === v) || (f.allowOther && v.startsWith("other:") && v.length <= 300); }

/** Runs a field's pattern on an answer: true on a match, false on none, null when it was stopped (the pattern is then skipped). The server passes one with a time limit. */
export type PatternRunner = (pattern: string, value: string, fieldId: string) => boolean | null;
const runPattern: PatternRunner = (pattern, value) => new RegExp(pattern, "u").test(value);

export function validateField(f: Field, value: AnswerValue | undefined, run: PatternRunner = runPattern): AnswerErrorCode | null {
  if (isEmpty(value)) return null; // requiredness is the engine's decision
  const v = f.validation;
  switch (f.type) {
    case "short_text": case "long_text": case "email": case "url": case "phone": {
      const s = typeof value === "string" ? value : f.type === "phone" && value !== null && typeof value === "object" && !Array.isArray(value) && typeof (value as { e164?: unknown }).e164 === "string" ? (value as { e164: string }).e164 : null;
      if (s === null) return "type_mismatch";
      const max = f.type === "long_text" ? Math.min(v.maxLength ?? LIMITS.longTextChars, LIMITS.longTextChars) : (v.maxLength ?? LIMITS.defaultMaxLength);
      if (s.length > max) return "too_long";
      if (v.minLength !== undefined && s.length < v.minLength) return "too_short";
      if (f.type === "email" && !EMAIL.test(s)) return "invalid_email";
      if (f.type === "phone" && !plausiblePhone(s)) return "invalid_phone";
      if (f.type === "url") { try { if (!/^https?:$/.test(new URL(s).protocol)) return "invalid_url"; } catch { return "invalid_url"; } }
      // A stored pattern the safety check rejects (saved before the check was tightened) is skipped, not run.
      if (v.regex !== undefined && regexIsSafe(v.regex) && run(v.regex, s, f.id) === false) return "pattern";
      return null;
    }
    case "number": case "rating": case "opinion_scale": {
      // A number or a numeric string; Number() would also read [5] as 5 and store the array.
      if (typeof value !== "number" && typeof value !== "string") return "type_mismatch";
      const n = Number(value);
      if (!Number.isFinite(n)) return "type_mismatch";
      if (f.type !== "number" && !Number.isInteger(n)) return "type_mismatch";
      const min = f.scale?.min ?? v.min, max = f.scale?.max ?? v.max;
      if ((min !== undefined && n < min) || (max !== undefined && n > max)) return "out_of_range";
      return null;
    }
    case "yes_no": return typeof value !== "boolean" ? "type_mismatch" : v.mustBeYes && !value ? "required_missing" : null;
    case "select": case "picture_choice": return typeof value === "string" ? (isOption(f, value) ? null : "invalid_option") : "type_mismatch";
    case "multi_select": case "ranking": {
      if (!Array.isArray(value)) return "type_mismatch";
      if (value.some((x) => typeof x !== "string" || !isOption(f, x))) return "invalid_option";
      if (v.minSelections !== undefined && value.length < v.minSelections) return "too_few";
      if (v.maxSelections !== undefined && value.length > v.maxSelections) return "too_many";
      return null;
    }
    case "date": {
      if (typeof value !== "string" || !validDate(value)) return "type_mismatch";
      if ((v.minDate && value < v.minDate) || (v.maxDate && value > v.maxDate)) return "date_range";
      return null;
    }
    case "matrix": {
      if (typeof value !== "object" || Array.isArray(value) || value === null) return "type_mismatch";
      const rows = new Set((f.rows ?? []).map((r) => r.id)), cols = new Set((f.columns ?? []).map((c) => c.id));
      for (const [r, c] of Object.entries(value as Record<string, string | string[]>)) {
        if (!rows.has(r)) return "invalid_option";
        if ((Array.isArray(c) ? c : [c]).some((x) => !cols.has(x))) return "invalid_option";
      }
      return null;
    }
    case "address": {
      if (typeof value !== "object" || Array.isArray(value) || value === null) return "type_mismatch";
      for (const [k, x] of Object.entries(value as Record<string, unknown>)) if (!["line1", "line2", "city", "region", "postal", "country"].includes(k) || typeof x !== "string" || x.length > 300) return "type_mismatch";
      return null;
    }
    case "signature": return value && typeof value === "object" && typeof (value as { fileId?: unknown }).fileId === "string" ? null : "type_mismatch";
    case "file_upload": {
      if (!Array.isArray(value) || value.some((x) => typeof x !== "string")) return "type_mismatch";
      if (v.maxFiles !== undefined && value.length > v.maxFiles) return "too_many";
      return null;
    }
    case "statement": case "section": return "type_mismatch";
  }
}

export function validateAnswers(d: FormDefinition, answers: Answers, r: EvalResult, run?: PatternRunner): AnswerIssue[] {
  const issues: AnswerIssue[] = [];
  const byId = new Map(d.fields.map((f) => [f.id, f]));
  for (const id of Object.keys(answers)) {
    const f = byId.get(id);
    if (!f) { issues.push({ fieldId: id, code: "unknown_field" }); continue; }
    if (!r.visible.has(id)) { if (!isEmpty(answers[id])) issues.push({ fieldId: id, code: "hidden_field_answered" }); continue; }
    const code = validateField(f, answers[id], run);
    if (code) issues.push({ fieldId: id, code });
  }
  for (const id of r.required) if (isEmpty(answers[id]) && !issues.some((i) => i.fieldId === id)) issues.push({ fieldId: id, code: "required_missing" });
  return issues;
}
