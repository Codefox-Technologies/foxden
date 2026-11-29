/**
 * An action's `inputSchema` (JSON Schema, from Admin's `actions` op) as a form, and the form's values back as
 * the call's arguments. Handles what a person can type in a palette: string, number, integer, boolean, enum,
 * and an array of strings as a comma list. A schema with anything else in it (an object, a nested array, a
 * union) becomes one JSON textarea for the whole call. An optional property its tool marks `deprecated` (JSON
 * Schema's own keyword: kept for callers that already send it, never asked of a person) is left off the form
 * instead. Pure, so a test imports it as it is.
 */

export type FieldKind = "string" | "number" | "integer" | "boolean" | "enum" | "list";

export type FormField = {
  name: string;
  /**
   * The property's title, else its name as words (`stage_id`, `stageId` to "Stage id"). Its `description` is never
   * kept: a schema's descriptions are written for a model (other tools' names, instructions), not for a person.
   */
  label: string;
  kind: FieldKind;
  required: boolean;
  /** An enum's values, in the schema's order. */
  options?: readonly (string | number | boolean)[];
};

export type ActionForm =
  | { mode: "fields"; fields: FormField[] }
  | { mode: "json"; required: readonly string[] };

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);

/** The one type a property declares, ignoring `null` in a `["string", "null"]`; undefined when it declares none or several. */
function declaredType(schema: Json): string | undefined {
  const type = schema.type;
  if (typeof type === "string") return type;
  if (Array.isArray(type)) {
    const kinds = type.filter((t): t is string => typeof t === "string" && t !== "null");
    return kinds.length === 1 ? kinds[0] : undefined;
  }
  return undefined;
}

/** `stage_id` or `stageId` to "Stage id": what a person reads when the schema gives no title. */
export function nameAsWords(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fieldOf(name: string, schema: unknown, required: boolean): FormField | null {
  if (!isObject(schema)) return null;
  if (schema.oneOf || schema.anyOf || schema.allOf || schema.$ref) return null;
  const base = {
    name,
    label: typeof schema.title === "string" && schema.title ? schema.title : nameAsWords(name),
    required,
  };
  if (Array.isArray(schema.enum)) {
    const options = schema.enum.filter((v): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v));
    return options.length && options.length === schema.enum.length ? { ...base, kind: "enum", options } : null;
  }
  const type = declaredType(schema);
  if (type === "string" || type === "boolean" || type === "number" || type === "integer") return { ...base, kind: type };
  if (type === "array") {
    const items = isObject(schema.items) ? schema.items : null;
    return items && declaredType(items) === "string" && !items.enum ? { ...base, kind: "list" } : null;
  }
  return null;
}

/** The form for an action: one field per property, or a single JSON box when any property it asks for is too complex. */
export function formFor(inputSchema: unknown): ActionForm {
  const schema = isObject(inputSchema) ? inputSchema : {};
  const required = Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : [];
  const properties = schema.properties;
  if (properties === undefined && (schema.type === undefined || schema.type === "object")) return { mode: "fields", fields: [] };
  if (!isObject(properties) || (schema.type !== undefined && declaredType(schema) !== "object")) return { mode: "json", required };
  const fields: FormField[] = [];
  for (const [name, property] of Object.entries(properties)) {
    if (isObject(property) && property.deprecated === true && !required.includes(name)) continue;
    const field = fieldOf(name, property, required.includes(name));
    if (!field) return { mode: "json", required };
    fields.push(field);
  }
  // A long form is not a palette's: past a dozen the JSON box is quicker to type than to tab through.
  return fields.length > 12 ? { mode: "json", required } : { mode: "fields", fields };
}

export type FormProblem = { field: string; reason: "required" | "number" | "integer" | "json" };
export type BuiltArguments = { ok: true; arguments: Record<string, unknown> } | { ok: false; problem: FormProblem };

/** The JSON box's name in `values` and in a `FormProblem`. */
export const JSON_FIELD = "$json";

/** What was typed, as the call's arguments. Every value is the string the control holds ("" is unset). */
export function buildArguments(form: ActionForm, values: Readonly<Record<string, string>>): BuiltArguments {
  if (form.mode === "json") {
    const text = (values[JSON_FIELD] ?? "").trim();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        return { ok: false, problem: { field: JSON_FIELD, reason: "json" } };
      }
    }
    if (!isObject(parsed)) return { ok: false, problem: { field: JSON_FIELD, reason: "json" } };
    const missing = form.required.find((name) => parsed && (parsed as Json)[name] === undefined);
    return missing ? { ok: false, problem: { field: JSON_FIELD, reason: "required" } } : { ok: true, arguments: parsed };
  }
  const args: Record<string, unknown> = {};
  for (const field of form.fields) {
    const raw = (values[field.name] ?? "").trim();
    if (!raw) {
      if (field.required) return { ok: false, problem: { field: field.name, reason: "required" } };
      continue;
    }
    if (field.kind === "number" || field.kind === "integer") {
      const n = Number(raw);
      if (!Number.isFinite(n)) return { ok: false, problem: { field: field.name, reason: "number" } };
      if (field.kind === "integer" && !Number.isInteger(n)) return { ok: false, problem: { field: field.name, reason: "integer" } };
      args[field.name] = n;
    } else if (field.kind === "boolean") args[field.name] = raw === "true";
    else if (field.kind === "enum") args[field.name] = field.options?.find((option) => String(option) === raw) ?? raw;
    else if (field.kind === "list") {
      const items = raw.split(",").map((item) => item.trim()).filter(Boolean);
      if (!items.length) {
        if (field.required) return { ok: false, problem: { field: field.name, reason: "required" } };
        continue;
      }
      args[field.name] = items;
    } else args[field.name] = raw;
  }
  return { ok: true, arguments: args };
}
