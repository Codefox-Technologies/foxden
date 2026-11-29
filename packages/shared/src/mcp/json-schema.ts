/**
 * A zod (v3) schema as the plain JSON Schema `tools/list` carries, for a server on the shared JSON-RPC core
 * (`./server.ts`), whose tool definitions are JSON Schema rather than zod. Cape wrote it: each tool's input is the
 * very zod object its route validates with, so what a model is told it may send is what the route will accept.
 * Culpeo uses it to list its zod-described tools without the MCP SDK. Covers the zod both products use; anything
 * else is `{}`.
 *
 * It reads a schema's `_def` and never imports zod. The schema is typed structurally rather than as `z.ZodTypeAny`
 * because each product resolves zod to its own copy (../../AGENTS.md, "optional peer deps resolve to the consumer's
 * copy"), and two copies' classes are nominally different types.
 */
type Json = Record<string, unknown>;
type Def = { typeName: string; [k: string]: unknown };

/**
 * A zod schema, as far as this file reads one: v3 (`_def.typeName`) or `zod/v4` (`_def.type`, the same object as
 * `_zod.def`). Both give the same JSON Schema; `tests/json-schema-v4.test.ts` writes each construct twice and holds
 * them equal, because a tool's parameters are a contract with every connected client (`./contract.ts`).
 */
export interface ZodLike {
  readonly _def: unknown;
  readonly description?: string;
}

const defOf = (s: ZodLike) => s._def as Def;

/** A `zod/v4` schema names its kind in `type`; a v3 one in `typeName`. */
const isV4 = (d: Def) => d.typeName === undefined && typeof d.type === "string";
// v3 ZodArray and ZodBranded keep their element schema in `type`, so only a string there means v4.

/** True when an object property may be left out. */
export function isOptional(s: ZodLike): boolean {
  // `optin` is whatever input may be left out: "optional", and "defaulted" since zod 4.6 (v3's ZodDefault).
  if (isV4(defOf(s))) return (s as unknown as { _zod: { optin?: string } })._zod.optin !== undefined;
  const t = defOf(s).typeName;
  if (t === "ZodOptional" || t === "ZodDefault") return true;
  if (t === "ZodEffects") return isOptional(defOf(s).schema as ZodLike);
  if (t === "ZodReadonly") return isOptional(defOf(s).innerType as ZodLike);
  if (t === "ZodCatch") return true;
  return false;
}

export function toJsonSchema(s: ZodLike): Json {
  const d = defOf(s);
  const out = convert(s, d);
  return s.description && !out.description ? { ...out, description: s.description } : out;
}

function convert(s: ZodLike, d: Def): Json {
  if (isV4(d)) return convertV4(s, d);
  switch (d.typeName) {
    case "ZodString": {
      const out: Json = { type: "string" };
      for (const c of (d.checks as Array<{ kind: string; value?: unknown; regex?: RegExp }>) ?? []) {
        if (c.kind === "min") out.minLength = c.value;
        else if (c.kind === "max") out.maxLength = c.value;
        else if (c.kind === "length") { out.minLength = c.value; out.maxLength = c.value; }
        else if (c.kind === "regex" && c.regex) out.pattern = c.regex.source;
        else if (c.kind === "email") out.format = "email";
        else if (c.kind === "uuid") out.format = "uuid";
        else if (c.kind === "base64") out.contentEncoding = "base64";
        else if (c.kind === "url") out.format = "uri";
        else if (c.kind === "datetime") out.format = "date-time";
      }
      return out;
    }
    case "ZodNumber": {
      const checks = (d.checks as Array<{ kind: string; value?: number; inclusive?: boolean }>) ?? [];
      const out: Json = { type: checks.some(c => c.kind === "int") ? "integer" : "number" };
      for (const c of checks) {
        if (c.kind === "min") out[c.inclusive === false ? "exclusiveMinimum" : "minimum"] = c.value;
        else if (c.kind === "max") out[c.inclusive === false ? "exclusiveMaximum" : "maximum"] = c.value;
      }
      return out;
    }
    case "ZodBigInt": return { type: "integer" };
    case "ZodBoolean": return { type: "boolean" };
    case "ZodDate": return { type: "string", format: "date-time" };
    case "ZodNull": return { type: "null" };
    case "ZodLiteral": return { const: d.value };
    case "ZodEnum": return { type: "string", enum: d.values };
    case "ZodNativeEnum": return { enum: Object.values(d.values as object) };
    case "ZodArray": {
      const out: Json = { type: "array", items: toJsonSchema(d.type as ZodLike) };
      if (d.minLength) out.minItems = (d.minLength as { value: number }).value;
      if (d.maxLength) out.maxItems = (d.maxLength as { value: number }).value;
      return out;
    }
    case "ZodTuple": return { type: "array", items: (d.items as ZodLike[]).map(toJsonSchema) };
    case "ZodObject": {
      const shape = (s as unknown as { shape: Record<string, ZodLike> }).shape;
      const properties = Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, toJsonSchema(v)]));
      const required = Object.entries(shape).filter(([, v]) => !isOptional(v)).map(([k]) => k);
      return { type: "object", properties, ...(required.length ? { required } : {}),
        ...(defOf(s).unknownKeys === "strict" ? { additionalProperties: false } : {}) };
    }
    case "ZodRecord": return { type: "object", additionalProperties: toJsonSchema(d.valueType as ZodLike) };
    case "ZodUnion": case "ZodDiscriminatedUnion": {
      const options = (Array.isArray(d.options) ? d.options : [...(d.options as Map<unknown, ZodLike>).values()]) as ZodLike[];
      return { anyOf: options.map(toJsonSchema) };
    }
    case "ZodIntersection": return { allOf: [toJsonSchema(d.left as ZodLike), toJsonSchema(d.right as ZodLike)] };
    case "ZodOptional": return toJsonSchema(d.innerType as ZodLike);
    case "ZodDefault": return { ...toJsonSchema(d.innerType as ZodLike), default: (d.defaultValue as () => unknown)() };
    case "ZodNullable": { const inner = toJsonSchema(d.innerType as ZodLike); return { anyOf: [inner, { type: "null" }] }; }
    case "ZodEffects": return toJsonSchema(d.schema as ZodLike);
    case "ZodPipeline": return toJsonSchema(d.in as ZodLike);
    case "ZodBranded": return toJsonSchema(d.type as ZodLike);
    case "ZodCatch": case "ZodReadonly": return toJsonSchema(d.innerType as ZodLike);
    case "ZodLazy": return toJsonSchema((d.getter as () => ZodLike)());
    default: return {};
  }
}

type V4Check = { _zod: { def: { check: string; [k: string]: unknown } } };
const v4Checks = (d: Def): Array<{ check: string; [k: string]: unknown }> =>
  ((d.checks as V4Check[] | undefined) ?? []).map((c) => c._zod.def);

/** The v4 string formats the v3 reader maps; any other is left a plain string, as it always was. */
function applyV4Format(out: Json, format: unknown, pattern: unknown): void {
  if (format === "regex") { if (pattern instanceof RegExp) out.pattern = pattern.source; }
  else if (format === "email") out.format = "email";
  else if (format === "uuid") out.format = "uuid";
  else if (format === "base64") out.contentEncoding = "base64";
  else if (format === "url") out.format = "uri";
  else if (format === "datetime") out.format = "date-time";
}

function convertV4(s: ZodLike, d: Def): Json {
  const inner = (k: string) => toJsonSchema(d[k] as ZodLike);
  switch (d.type) {
    case "string": {
      const out: Json = { type: "string" };
      // `z.email()` and friends carry the format on the schema itself; `.email()` adds it as a check.
      if (d.format) applyV4Format(out, d.format, d.pattern);
      for (const c of v4Checks(d)) {
        if (c.check === "min_length") out.minLength = c.minimum;
        else if (c.check === "max_length") out.maxLength = c.maximum;
        else if (c.check === "length_equals") { out.minLength = c.length; out.maxLength = c.length; }
        else if (c.check === "string_format") applyV4Format(out, c.format, c.pattern);
      }
      return out;
    }
    case "number": {
      const checks = v4Checks(d);
      const isInt = d.format === "safeint" || checks.some((c) => c.check === "number_format" && c.format === "safeint");
      const out: Json = { type: isInt ? "integer" : "number" };
      for (const c of checks) {
        if (c.check === "greater_than") out[c.inclusive === false ? "exclusiveMinimum" : "minimum"] = c.value;
        else if (c.check === "less_than") out[c.inclusive === false ? "exclusiveMaximum" : "maximum"] = c.value;
      }
      return out;
    }
    case "bigint": return { type: "integer" };
    case "boolean": return { type: "boolean" };
    case "date": return { type: "string", format: "date-time" };
    case "null": return { type: "null" };
    case "literal": { const v = d.values as unknown[]; return v.length === 1 ? { const: v[0] } : { enum: v }; }
    case "enum": {
      const values = Object.values(d.entries as object);
      return values.every((v) => typeof v === "string") ? { type: "string", enum: values } : { enum: values };
    }
    case "array": {
      const out: Json = { type: "array", items: inner("element") };
      for (const c of v4Checks(d)) {
        if (c.check === "min_length") out.minItems = c.minimum;
        else if (c.check === "max_length") out.maxItems = c.maximum;
      }
      return out;
    }
    case "tuple": return { type: "array", items: (d.items as ZodLike[]).map(toJsonSchema) };
    case "object": {
      const shape = d.shape as Record<string, ZodLike>;
      const properties = Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, toJsonSchema(v)]));
      const required = Object.entries(shape).filter(([, v]) => !isOptional(v)).map(([k]) => k);
      const strict = (d.catchall as ZodLike | undefined)?._def !== undefined && (d.catchall as { _def: Def })._def.type === "never";
      return { type: "object", properties, ...(required.length ? { required } : {}), ...(strict ? { additionalProperties: false } : {}) };
    }
    case "record": return { type: "object", additionalProperties: inner("valueType") };
    case "union": return { anyOf: (d.options as ZodLike[]).map(toJsonSchema) };
    case "intersection": return { allOf: [inner("left"), inner("right")] };
    case "optional": return inner("innerType");
    case "default": return { ...inner("innerType"), default: d.defaultValue };
    case "nullable": return { anyOf: [inner("innerType"), { type: "null" }] };
    // A refinement is a check in v4, so a pipe is only ever a transform: `schema.transform()` reads its input,
    // and `z.preprocess()` (a transform in front) reads the schema behind it, as v3's ZodEffects did.
    case "pipe": return toJsonSchema(((d.in as ZodLike)._def as Def).type === "transform" ? (d.out as ZodLike) : (d.in as ZodLike));
    case "catch": case "readonly": return inner("innerType");
    case "lazy": return toJsonSchema((d.getter as () => ZodLike)());
    default: return {};
  }
}

/**
 * The top-level properties of a body schema. An object gives its own; a union of objects (a route that takes one of
 * several shapes, discriminated by a field) gives every option's properties, the discriminator as an enum, and as
 * required only what every option requires: `tools/list` wants one object, and the route still decides which shape.
 */
export function bodyProperties(s: ZodLike): { properties: Record<string, Json>; required: string[] } {
  const d = defOf(s);
  if (isV4(d) && d.type === "pipe") {
    return bodyProperties(((d.in as ZodLike)._def as Def).type === "transform" ? (d.out as ZodLike) : (d.in as ZodLike));
  }
  if (d.typeName === "ZodEffects") return bodyProperties(d.schema as ZodLike);
  if (d.typeName === "ZodObject" || (isV4(d) && d.type === "object")) {
    const j = toJsonSchema(s) as { properties: Record<string, Json>; required?: string[] };
    return { properties: j.properties, required: j.required ?? [] };
  }
  if (d.typeName === "ZodUnion" || d.typeName === "ZodDiscriminatedUnion" || (isV4(d) && d.type === "union")) {
    const options = (Array.isArray(d.options) ? d.options : [...(d.options as Map<unknown, ZodLike>).values()]) as ZodLike[];
    const parts = options.map(bodyProperties);
    const properties: Record<string, Json> = {};
    for (const p of parts) for (const [k, v] of Object.entries(p.properties)) {
      const was = properties[k];
      // A discriminator: each option's literal, gathered into one enum.
      if (was && "const" in was && "const" in v) properties[k] = { enum: [was.const, v.const] };
      else if (was && Array.isArray(was.enum) && "const" in v) properties[k] = { enum: [...was.enum, v.const] };
      else properties[k] ??= v;
    }
    const required = parts.reduce<string[]>((acc, p, i) => i === 0 ? p.required : acc.filter(r => p.required.includes(r)), []);
    return { properties, required };
  }
  return { properties: {}, required: [] };
}
