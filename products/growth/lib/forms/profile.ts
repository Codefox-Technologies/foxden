import type { FormField, FormFieldAsk, FormFieldMeasure } from "@/lib/db/schema";

/**
 * Known means only a link in Growth's own email (`gk`) or a remembered browser joined to the person. Growth never
 * shows what it knows: every answer that says which fields to show names fields, never a value. The address is always
 * asked. Client-safe; the database's side is `./profile-read.ts`.
 */

export const PROFILE_LIMITS = { fromSignup: { min: 2, max: 20 }, newAtOnce: { min: 1, max: 5 } } as const;

export const fieldName = (f: Pick<FormField, "field" | "key">): string => (f.field === "attribute" ? `attr:${f.key}` : f.field);

/** How a field is asked; a field written before progressive profiling reads as `always`. */
export const askOf = (f: Pick<FormField, "ask">): FormFieldAsk => f.ask ?? "always";

/** A field name as the facts hold it: an attribute's key in lower case, so two forms that spell it differently agree. */
const factName = (name: string): string => (name.startsWith("attr:") ? `attr:${name.slice(5).toLowerCase()}` : name);

export interface KnownFacts {
  /** Field names (as `fieldName` makes them) whose value is not empty. */
  filled: ReadonlySet<string>;
  signups: number;
}

export function filledFrom(values: { firstName?: string | null; lastName?: string | null; company?: string | null; attributes?: Readonly<Record<string, unknown>> | null }): Set<string> {
  const out = new Set<string>();
  if (values.firstName?.trim()) out.add("first_name");
  if (values.lastName?.trim()) out.add("last_name");
  if (values.company?.trim()) out.add("company");
  for (const [k, v] of Object.entries(values.attributes ?? {})) if (typeof v === "string" ? v.trim() : v != null) out.add(factName(`attr:${k}`));
  return out;
}

/**
 * `person` null is someone we do not know: asked every `unknown` field (within `newAtOnce`) and none "from their Nth
 * sign-up".
 */
export function fieldsToAsk(form: { fields: readonly FormField[]; newAtOnce: number | null }, person: KnownFacts | null): string[] {
  const out: string[] = [];
  let fresh = 0;
  for (const f of form.fields) {
    const name = fieldName(f);
    const ask = askOf(f);
    if (ask === "always") {
      out.push(name);
      continue;
    }
    const wanted = ask === "unknown" ? !person || !person.filled.has(factName(name)) : person !== null && person.signups >= (f.fromSignup ?? PROFILE_LIMITS.fromSignup.min) - 1;
    if (!wanted || (form.newAtOnce && fresh >= form.newAtOnce)) continue;
    fresh++;
    out.push(name);
  }
  return out;
}

export const firstTimeSet = (form: { fields: readonly FormField[]; newAtOnce: number | null }): string[] => fieldsToAsk(form, null);

/** Whether a form asks any field by who is asking: only such a form's page and script ask which fields to show. */
export const isProgressive = (form: { fields: readonly FormField[] }): boolean => form.fields.some((f) => askOf(f) !== "always");

export const FIELD_MEASURES: readonly FormFieldMeasure[] = ["heard"];

/**
 * "How did you hear about us?" asks what the `heard` survey starter asks (`lib/feedback/starters.ts`), and its mark
 * brings the answers to Results' "What they told us".
 */
export const READY_FIELDS: Readonly<Record<FormFieldMeasure, FormField>> = {
  heard: { field: "attribute", key: "heard_about_us", label: "How did you hear about us?", required: false, ask: "unknown", measures: "heard" },
};
