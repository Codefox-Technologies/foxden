import { sql } from "drizzle-orm";
import { one, type Tx } from "@/lib/db/tx";
import { DomainError } from "../errors";
import { fieldType } from "../fields/registry";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { redirectAllowed, redirectUrl } from "./form-logic";
import {
  FORM_CHOICE_TYPES, FORM_CLOSED_MAX, FORM_CONDITION_OPS, FORM_MAX_RESPONSES,
  type FormCondition, type FormSettings,
} from "./types";

/**
 * Checked against the type when the view is saved. A question taken off the form drops its condition, its
 * required mark and its hidden mark; one that other questions read can't be taken off until they change.
 */
const invalid = (m: string) => new DomainError("validation", m);

/**
 * A required field nothing fills: a form must ask it, always. Must match the record command's own check
 * (checkRequired): a tick box is never missing.
 */
export const mustAsk = (f: FieldDef): boolean =>
  f.required && !f.archivedAt && f.type !== "checkbox" && fieldType(f.type).storage !== "none" && (f.defaultValue === null || f.defaultValue === undefined);

type Logic = Pick<FormSettings, "conditions" | "required" | "prefill" | "hidden" | "redirect" | "closesAt" | "maxResponses" | "closedMessage">;

function keyList(raw: unknown, fields: readonly string[], what: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 40) throw invalid(`A form's ${what} are a list of its questions.`);
  return fields.filter((k) => raw.includes(k));
}

function conditionOf(defs: ObjectTypeDef, fields: readonly string[], key: string, raw: unknown): FormCondition {
  const at = fields.indexOf(key);
  const name = defs.fields.find((f) => f.key === key)?.name ?? key;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid(`${name}'s condition needs a question and a test.`);
  const c = raw as { field?: unknown; op?: unknown; values?: unknown };
  const src = typeof c.field === "string" ? defs.fields.find((f) => f.key === c.field && !f.archivedAt) : undefined;
  const from = src ? fields.indexOf(src.key) : -1;
  if (!src) throw invalid(`${name}'s condition reads a question this form doesn't ask.`);
  if (from < 0) throw invalid(`${name} is asked only after ${src.name}'s answer, so ${src.name} stays on the form until ${name}'s condition changes.`);
  if (from >= at) throw invalid(`${name} reads ${src.name}, so it has to come after it.`);
  if (!(FORM_CONDITION_OPS as readonly unknown[]).includes(c.op)) throw invalid(`${name}'s condition is "is", "is not", "answered" or "not answered".`);
  const op = c.op as FormCondition["op"];
  if (op === "answered" || op === "unanswered") return { field: src.key, op };
  if (!(FORM_CHOICE_TYPES as readonly string[]).includes(src.type)) throw invalid(`${src.name} has no choices to match; ask ${name} when it is answered instead.`);
  if (!Array.isArray(c.values) || c.values.length > 50) throw invalid(`Pick the answers to ${src.name} that ask ${name}.`);
  const options = src.type === "status"
    ? (defs.stages.get(src.id) ?? []).map((s) => ({ id: s.key, archived: !!s.archivedAt }))
    : (src.options.choices ?? []).map((ch) => ({ id: ch.id, archived: !!ch.archived }));
  const values: string[] = [];
  for (const v of c.values) {
    const o = options.find((x) => x.id === v);
    if (!o) throw invalid(`"${String(v).slice(0, 60)}" isn't an answer to ${src.name}.`);
    if (!o.archived && !values.includes(o.id)) values.push(o.id); // An answer archived since goes quietly
  }
  if (!values.length) throw invalid(`Pick the answers to ${src.name} that ask ${name}.`);
  return { field: src.key, op, values };
}

export function formLogic(defs: ObjectTypeDef, fields: readonly string[], raw: Partial<FormSettings> | undefined): Logic {
  const out: Logic = {};
  const byKey = (k: string) => defs.fields.find((f) => f.key === k)!;

  if (raw?.conditions !== undefined && raw.conditions !== null) {
    if (typeof raw.conditions !== "object" || Array.isArray(raw.conditions)) throw invalid("A form's conditions are a map of question to condition.");
    const conditions: Record<string, FormCondition> = {};
    for (const [k, c] of Object.entries(raw.conditions)) {
      if (!fields.includes(k) || c === null) continue; // A question since taken off drops its condition
      if (mustAsk(byKey(k))) throw invalid(`${byKey(k).name} is required on this board, so the form always asks it.`);
      conditions[k] = conditionOf(defs, fields, k, c);
    }
    if (Object.keys(conditions).length) out.conditions = conditions;
  }

  if (raw?.prefill !== undefined && raw.prefill !== null && typeof raw.prefill !== "boolean") throw invalid("Answers from the link are on or off.");
  if (raw?.prefill) out.prefill = true;
  // Hidden questions are answered only by the link, so without `prefill` there are none.
  const hidden = out.prefill ? keyList(raw?.hidden, fields, "hidden questions") : [];
  for (const k of hidden) if (mustAsk(byKey(k))) throw invalid(`${byKey(k).name} is required on this board, so it can't be hidden.`);
  if (hidden.length) out.hidden = hidden;

  const required = keyList(raw?.required, fields, "required questions");
  for (const k of required) if (hidden.includes(k)) throw invalid(`${byKey(k).name} is hidden, so the form can't insist on it: whoever opens the link couldn't answer it.`);
  if (required.length) out.required = required;

  if (raw?.redirect !== undefined && raw.redirect !== null && raw.redirect !== "") {
    const url = redirectUrl(raw.redirect);
    if (!url) throw invalid("Send people to a full https address, like https://example.com/thanks.");
    out.redirect = url;
  }

  if (raw?.closesAt !== undefined && raw.closesAt !== null && raw.closesAt !== "") {
    const t = typeof raw.closesAt === "string" ? Date.parse(raw.closesAt) : Number.NaN;
    if (!Number.isFinite(t) || t < Date.UTC(2000, 0, 1) || t > Date.UTC(2200, 0, 1)) throw invalid("Pick when the form closes.");
    out.closesAt = new Date(t).toISOString();
  }
  if (raw?.maxResponses !== undefined && raw.maxResponses !== null) {
    const n = raw.maxResponses;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > FORM_MAX_RESPONSES) throw invalid(`A response limit is a whole number from 1 to ${FORM_MAX_RESPONSES.toLocaleString("en-GB")}.`);
    out.maxResponses = n;
  }
  if (raw?.closedMessage !== undefined && raw.closedMessage !== null) {
    if (typeof raw.closedMessage !== "string") throw invalid("A closed form's message is words.");
    const t = raw.closedMessage.trim();
    if (t.length > FORM_CLOSED_MAX) throw invalid(`A closed form's message is at most ${FORM_CLOSED_MAX} characters.`);
    if (t) out.closedMessage = t;
  }
  return out;
}

/** The workspace's list of sites a form may send people on to (an admin's; empty: none). */
export async function formRedirectOrigins(tx: Tx, workspaceId: Id): Promise<string[]> {
  return (await one<{ o: string[] }>(tx, sql`SELECT form_redirect_origins AS o FROM workspace WHERE id = ${workspaceId}`))?.o ?? [];
}

/** An unchanged redirect never blocks other edits. */
export async function assertRedirectAllowed(tx: Tx, workspaceId: Id, url: string): Promise<void> {
  if (redirectAllowed(url, await formRedirectOrigins(tx, workspaceId))) return;
  throw invalid(`${new URL(url).origin} isn't on this workspace's list of sites a form may send people to. A manager can add it in Settings, Sharing.`);
}
