import { z } from "zod/v4";

/**
 * Structured outputs refuse numeric, string-length, pattern and array-count limits, property-name rules,
 * any object not closed with `additionalProperties: false`, and recursion. So callModel sends the same
 * shape with those limits dropped, and checks the FULL zod schema itself on every answer.
 * What trimming can't fix (recursion, a map of free-form keys) is left in place, so
 * `providerSchemaProblems` names it and callModel refuses to send it.
 */

export const PROVIDER_REFUSED_KEYWORDS = [
  "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minItems", "maxItems", "pattern", "propertyNames", "patternProperties",
] as const;

/** String formats the provider accepts; any other `format` is dropped (zod still checks it). */
export const PROVIDER_FORMATS: ReadonlySet<string> = new Set(["date-time", "time", "date", "duration", "email", "hostname", "uri", "ipv4", "ipv6", "uuid"]);

const REFUSED: ReadonlySet<string> = new Set(PROVIDER_REFUSED_KEYWORDS);
/** Keys whose value is a map of names to schemas: the names are never read as keywords. */
const SCHEMA_MAPS: ReadonlySet<string> = new Set(["properties", "$defs", "definitions", "dependentSchemas"]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const isObjectNode = (o: Json) => o.type === "object" || "properties" in o;
/** An object whose extra keys are themselves typed (a z.record): closing it would allow only `{}`. */
const isMap = (o: Json) => !("properties" in o) && (isObject(o.additionalProperties) && Object.keys(o.additionalProperties).length > 0 || "propertyNames" in o || "patternProperties" in o);

export function fullJsonSchema(schema: z.ZodType): Json {
  const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }) as Json;
  return rest;
}

export function providerSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(providerSchema);
  if (!isObject(schema)) return schema;
  const out: Json = {};
  const map = isMap(schema);
  for (const [k, v] of Object.entries(schema)) {
    if (REFUSED.has(k) && !map) continue;
    if (k === "format" && (typeof v !== "string" || !PROVIDER_FORMATS.has(v))) continue;
    if (SCHEMA_MAPS.has(k) && isObject(v)) {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, d]) => [name, providerSchema(d)]));
      continue;
    }
    out[k] = providerSchema(v);
  }
  if (isObjectNode(schema) && !map) out.additionalProperties = false;
  return out;
}

export function outputJsonSchema(schema: z.ZodType): Json {
  return providerSchema(fullJsonSchema(schema)) as Json;
}

/** Empty when the provider would take it. */
export function providerSchemaProblems(schema: unknown): string[] {
  const problems: string[] = [];
  const refsOf = new Map<string, Set<string>>();
  const walk = (node: unknown, path: string, def: string | null): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((x, i) => walk(x, `${path}[${i}]`, def)); return; }
    const o = node as Json;
    for (const k of PROVIDER_REFUSED_KEYWORDS) if (k in o) problems.push(`${path}: ${k}`);
    if (typeof o.format === "string" && !PROVIDER_FORMATS.has(o.format)) problems.push(`${path}: format ${o.format}`);
    if (isObjectNode(o) && o.additionalProperties !== false) problems.push(`${path}: an open object (additionalProperties must be false)`);
    if (typeof o.$ref === "string") {
      const target = /^#\/(?:\$defs|definitions)\/(.+)$/.exec(o.$ref)?.[1] ?? (o.$ref === "#" ? "#" : null);
      if (target) refsOf.set(def ?? "#", (refsOf.get(def ?? "#") ?? new Set()).add(target));
    }
    for (const [k, v] of Object.entries(o)) {
      const names = isObject(v) ? v : null;
      // A map of names to schemas: walk each schema, never read a name as a keyword.
      if ((k === "$defs" || k === "definitions") && names) for (const [name, d] of Object.entries(names)) walk(d, `${path}.${k}.${name}`, name);
      else if ((k === "properties" || k === "dependentSchemas") && names) for (const [name, d] of Object.entries(names)) walk(d, `${path}.${k}.${name}`, def);
      else walk(v, `${path}.${k}`, def);
    }
  };
  walk(schema, "$", null);
  // Recursion: a definition that reaches itself (or the root) through $refs.
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    for (const n of refsOf.get(from) ?? []) {
      if (n === to) return true;
      if (!seen.has(n)) { seen.add(n); if (reaches(n, to, seen)) return true; }
    }
    return false;
  };
  for (const name of refsOf.keys()) if (reaches(name, name)) problems.push(`$: recursive (${name} refers to itself)`);
  return [...new Set(problems)];
}
