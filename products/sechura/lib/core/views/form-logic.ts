import type { FieldDef } from "../types";
import type { FormCondition, FormSettings } from "./types";

/**
 * Pure and client-safe, so the page and the server decide the same way.
 * - A question that isn't asked is never required, and its answer is dropped on the server, whatever the
 * browser sent.
 * - A question the board requires is always asked: the record can't be made without it.
 * - Hidden questions are never drawn; their answers come only from the link, and count like any answer.
 * - A link's value that doesn't fit its question is left out.
 */

/** Only the details needed to render and prefill a question belong on a public page. */
export type FormField = Pick<FieldDef, "key" | "name" | "type" | "options" | "required">;
/** What a form's control holds for one question (FormView's state). */
export type FormRaw = string | boolean | string[] | { start: string; end: string };

const isAnswered = (v: unknown): boolean =>
  v !== undefined && v !== null && !(typeof v === "string" && !v.trim()) && v !== false && !(Array.isArray(v) && v.length === 0)
  && !(typeof v === "object" && !Array.isArray(v) && v !== null && "start" in v && !(v as { start: string }).start);

/** An API value or a control's raw state: both match the same way. */
export function conditionHolds(c: FormCondition, v: unknown): boolean {
  if (!("values" in c)) return c.op === "answered" ? isAnswered(v) : !isAnswered(v);
  const got = (Array.isArray(v) ? v : isAnswered(v) ? [v] : []).map(String);
  const any = got.some((x) => c.values.includes(x));
  return c.op === "is" ? any : !any;
}

/**
 * Hidden-from-view questions count too. `boardRequired`: the questions the board itself requires, always
 * asked.
 */
export function activeQuestions(settings: Pick<FormSettings, "fields" | "conditions">, answers: Readonly<Record<string, unknown>>, boardRequired: ReadonlySet<string> = new Set()): Set<string> {
  const active = new Set<string>();
  for (const k of settings.fields) {
    const c = settings.conditions?.[k];
    if (!c || boardRequired.has(k) || (active.has(c.field) && conditionHolds(c, answers[c.field]))) active.add(k);
  }
  return active;
}

/** A board-required one is always drawn. */
export function shownQuestions(settings: Pick<FormSettings, "fields" | "conditions" | "hidden" | "prefill">, answers: Readonly<Record<string, unknown>>, boardRequired: ReadonlySet<string> = new Set()): Set<string> {
  const hidden = new Set(settings.prefill ? settings.hidden ?? [] : []);
  return new Set([...activeQuestions(settings, answers, boardRequired)].filter((k) => !hidden.has(k) || boardRequired.has(k)));
}

/** The board's own required fields are the record command's to check. */
export const formRequires = (settings: Pick<FormSettings, "required">, key: string): boolean => !!settings.required?.includes(key);

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s: string) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const NUMBER = /^-?\d{1,15}(\.\d{1,6})?$/;
const TRUE = new Set(["1", "true", "yes", "on", "y"]);

type Choice = { id: string; label: string };
const pick = (choices: readonly Choice[], s: string): string | null => {
  const t = s.trim();
  const lower = t.toLowerCase();
  return (choices.find((c) => c.id === t) ?? choices.find((c) => c.label.toLowerCase() === lower))?.id ?? null;
};

/** Undefined when it doesn't fit. */
export function prefillValue(f: FormField, stages: ReadonlyArray<{ key: string; label: string }>, raw: string | string[]): FormRaw | undefined {
  const all = (Array.isArray(raw) ? raw : [raw]).map((x) => x.slice(0, 5000));
  const s = all[0] ?? "";
  if (!s && f.type !== "multi_select" && f.type !== "tags") return undefined;
  switch (f.type) {
    case "text": case "email": case "phone": case "url": return s.slice(0, 500);
    case "long_text": return s;
    case "number": case "percent": case "rating": case "duration": case "currency": return NUMBER.test(s.trim()) ? s.trim() : undefined;
    case "checkbox": return TRUE.has(s.trim().toLowerCase()) ? true : undefined;
    case "status": return pick(stages.map((x) => ({ id: x.key, label: x.label })), s) ?? undefined;
    case "select": return pick((f.options.choices ?? []).filter((c) => !c.archived), s) ?? undefined;
    case "multi_select": case "tags": {
      const choices = (f.options.choices ?? []).filter((c) => !c.archived);
      const ids = [...new Set(all.flatMap((x) => x.split(",")).map((x) => pick(choices, x)).filter((x): x is string => !!x))];
      return ids.length ? ids : undefined;
    }
    case "date": return validDay(s) ? s : undefined;
    case "datetime": return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) && validDay(s.slice(0, 10)) && Number(s.slice(11, 13)) < 24 && Number(s.slice(14, 16)) < 60 ? s : undefined;
    case "date_range": {
      const [a, b] = s.split(/\.\.|,/);
      return a && b && validDay(a) && validDay(b) && a <= b ? { start: a, end: b } : undefined;
    }
    default: return undefined;
  }
}

export function prefillFrom(form: { settings: Pick<FormSettings, "prefill">; fields: readonly FormField[]; stages: Readonly<Record<string, ReadonlyArray<{ key: string; label: string }>>> },
  params: Readonly<Record<string, string | string[] | undefined>>): { title?: string; raw: Record<string, FormRaw> } {
  const out: { title?: string; raw: Record<string, FormRaw> } = { raw: {} };
  if (!form.settings.prefill) return out;
  const t = params.title;
  const title = (Array.isArray(t) ? t[0] : t)?.trim();
  if (title) out.title = title.slice(0, 500);
  for (const f of form.fields) {
    const p = params[f.key];
    if (!Object.hasOwn(params, f.key) || p === undefined) continue;
    const v = prefillValue(f, form.stages[f.key] ?? [], p);
    if (v !== undefined) out.raw[f.key] = v;
  }
  return out;
}

export type FormClosed = { why: "date"; at: string } | { why: "full"; limit: number } | null;

/** Whether the form has stopped taking responses: past its closing time, or at its limit. */
export function formClosed(settings: Pick<FormSettings, "closesAt" | "maxResponses">, responses: number, now = new Date()): FormClosed {
  if (settings.closesAt && Date.parse(settings.closesAt) <= now.getTime()) return { why: "date", at: settings.closesAt };
  if (settings.maxResponses && responses >= settings.maxResponses) return { why: "full", limit: settings.maxResponses };
  return null;
}

export const CLOSED_WORDS = "This form isn't taking responses.";

/** It can't leave the form, or move below them, while there are any. */
export function readersOf(conditions: FormSettings["conditions"], key: string): string[] {
  return Object.entries(conditions ?? {}).filter(([, c]) => c.field === key).map(([k]) => k);
}

/** https (http only to localhost), no credentials. null: not one. */
export function redirectUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2000) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
  if (u.username || u.password || !/^[a-z0-9.-]+$/.test(u.hostname)) return null;
  return u.href;
}

/** Whether `url` (a redirectUrl) is on `origins`, the workspace's list of sites. */
export function redirectAllowed(url: string, origins: readonly string[]): boolean {
  const safe = redirectUrl(url);
  return safe !== null && origins.includes(new URL(safe).origin);
}
