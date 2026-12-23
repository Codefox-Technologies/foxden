import { isCurrency } from "./currency";
import { RE2JS } from "re2js";
import { isUuid } from "@/lib/ids";
import { isStorableDate, isStorableInstant, isStorableText } from "../storable";
import { isChipColour, parseColour } from "./colours";
import { parseCountry } from "./countries";
import { parseTimeOfDay } from "./time-of-day";
import { normaliseUnit, unitProblem } from "./units";
import { canonicalZone } from "./world-clock";
import type { ComputedResult, FieldDef, FieldOptions, FieldTypeKey, StageDef } from "../types";

/**
 * Storage:
 * column: `f_<hex>` on the type's table (+ `n_<hex>` for text types: the normalised form, COLLATE "C")
 * multi: rows in `record_multi` (every value is an id)
 * link: edges in `record_link`
 * none: nothing on the record (button; time_tracking, whose entries live in `time_entry`)
 * Computed fields are `column` storage written only by the compute worker. Their kind depends on
 * `resultType`, so value paths ask `specFor(field)`, never `fieldType(type)`.
 */
export type Storage = "column" | "multi" | "link" | "none";
export type ValueKind = "text" | "number" | "integer" | "ref" | "bool" | "date" | "datetime" | "daterange" | "json" | "multi" | "link" | "none";

export type ParseResult<V> = { ok: true; value: V } | { ok: false; message: string };
export interface ParseContext {
  /** Stages of this field when it is a status field. */
  stages?: ReadonlyArray<StageDef>;
  /** Conditions may name archived stages/choices; writes may not. */
  allowArchived?: boolean;
}

export interface FieldTypeSpec {
  key: FieldTypeKey;
  storage: Storage;
  kind: ValueKind;
  /** Column type for `column` storage. */
  sqlType: string | null;
  /** Text types keep a normalised shadow column. */
  norm: boolean;
  multi: boolean;
  /** `null` clears. */
  parse(input: unknown, field: FieldDef, ctx: ParseContext): ParseResult<unknown>;
  operators: ReadonlyArray<string>;
  sortable: boolean;
  convertsTo: ReadonlyArray<FieldTypeKey>;
}

const ok = <V>(value: V): ParseResult<V> => ({ ok: true, value });
const fail = (message: string): ParseResult<never> => ({ ok: false, message });
const isEmpty = (v: unknown) => v === null || v === undefined || v === "";

const CMP = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "is_empty", "is_not_empty"] as const;
const TEXT_OPS = [...CMP, "contains", "not_contains"] as const;
const REF_OPS = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"] as const;
const MULTI_OPS = ["contains", "not_contains", "contains_any", "contains_all", "is_empty", "is_not_empty"] as const;
const LINK_OPS = ["contains", "not_contains", "is_empty", "is_not_empty"] as const;
/** A value that is one of a fixed set, kept as text (a country, a colour, a zone). */
const ONE_OF_OPS = ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"] as const;

function checkLength(s: string, field: FieldDef): ParseResult<string> {
  const max = field.validation?.maxLength ?? (field.type === "long_text" ? 100_000 : 2_000);
  if (s.length > max) return fail(`${field.name} must be ${max} characters or fewer.`);
  if (field.validation?.pattern) {
    const re = compilePattern(field.validation.pattern);
    if (!re) return fail(`${field.name} has an invalid pattern.`);
    if (!re.matcher(s).find()) return fail(`${field.name} isn't in the expected format.`);
  }
  return ok(s);
}

/**
 * A validation pattern runs on every write and a board's owner sets it without review, so it runs on RE2
 * (linear time), never on the backtracking RegExp engine, where `^(a+)+$` blocks the process for hours.
 * Patterns RE2 can't run (look-arounds, back-references) are refused when set; one stored before is
 * invalid.
 */
const patterns = new Map<string, RE2JS | null>();
function compilePattern(pattern: string): RE2JS | null {
  let re = patterns.get(pattern);
  if (re === undefined) {
    try { re = RE2JS.compile(pattern); } catch { re = null; }
    if (patterns.size >= 500) patterns.clear();
    patterns.set(pattern, re);
  }
  return re;
}

/** Null when it's fine. */
export function patternProblem(validation: { pattern?: unknown } | null | undefined): string | null {
  const p = validation?.pattern;
  if (p === undefined || p === null || p === "") return null;
  if (typeof p !== "string" || p.length > 500 || !compilePattern(p))
    return "That pattern can't be used: look-arounds (?=…) and back-references (\\1) aren't supported.";
  return null;
}

function textSpec(key: FieldTypeKey, check?: (s: string, f: FieldDef) => ParseResult<string>): FieldTypeSpec {
  return {
    key, storage: "column", kind: "text", sqlType: "text", norm: true, multi: false, sortable: true,
    operators: TEXT_OPS,
    convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      if (typeof input !== "string") return fail(`${field.name} must be text.`);
      if (!isStorableText(input)) return fail(`${field.name} contains a character that can't be stored.`);
      const s = key === "long_text" ? input : input.trim();
      if (s === "") return ok(null);
      const len = checkLength(s, field);
      if (!len.ok) return len;
      return check ? check(s, field) : ok(s);
    },
  };
}

/** A value read into its one canonical text form (`read` gives null when it isn't one). */
function oneOfSpec(key: FieldTypeKey, operators: ReadonlyArray<string>, read: (s: string) => string | null, what: string): FieldTypeSpec {
  return {
    key, storage: "column", kind: "text", sqlType: "text", norm: true, multi: false, sortable: true, operators, convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      if (typeof input !== "string" || input.length > 100) return fail(`${field.name} must be ${what}.`);
      const v = read(input);
      return v === null ? fail(`${field.name} must be ${what}.`) : ok(v);
    },
  };
}

function numberSpec(key: FieldTypeKey, opts: { integer?: boolean; min?: number } = {}): FieldTypeSpec {
  return {
    key, storage: "column", kind: opts.integer ? "integer" : "number",
    sqlType: key === "currency" ? "bigint" : "numeric", norm: false, multi: false, sortable: true,
    operators: CMP, convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const n = typeof input === "string" && input.trim() !== "" ? Number(input) : input;
      if (typeof n !== "number" || !Number.isFinite(n)) return fail(`${field.name} must be a number.`);
      if (opts.integer && !Number.isInteger(n)) return fail(`${field.name} must be a whole number.`);
      if (opts.integer && !Number.isSafeInteger(n)) return fail(`${field.name} is too large.`);
      const min = field.validation?.min ?? opts.min;
      const max = field.validation?.max ?? (key === "rating" ? field.options.max ?? 5 : undefined);
      if (min !== undefined && n < min) return fail(`${field.name} must be at least ${min}.`);
      if (max !== undefined && n > max) return fail(`${field.name} must be at most ${max}.`);
      return ok(n);
    },
  };
}

function choiceId(input: unknown, field: FieldDef, ctx: ParseContext): ParseResult<string> {
  const choices = field.options.choices ?? [];
  const hit = choices.find((c) => c.id === input) ??
    (typeof input === "string" ? choices.find((c) => c.label.toLowerCase() === input.trim().toLowerCase()) : undefined);
  if (!hit) return fail(`"${String(input)}" isn't an option for ${field.name}.`);
  if (hit.archived && !ctx.allowArchived) return fail(`"${hit.label}" is no longer an option for ${field.name}.`);
  return ok(hit.id);
}

function refSpec(key: FieldTypeKey, resolve: (input: unknown, f: FieldDef, ctx: ParseContext) => ParseResult<string>): FieldTypeSpec {
  return {
    key, storage: "column", kind: "ref", sqlType: "uuid", norm: false, multi: false, sortable: true,
    operators: REF_OPS, convertsTo: [],
    parse(input, field, ctx) {
      if (isEmpty(input)) return ok(null);
      return resolve(input, field, ctx);
    },
  };
}

function multiSpec(key: FieldTypeKey, resolve: (input: unknown, f: FieldDef, ctx: ParseContext) => ParseResult<string>): FieldTypeSpec {
  return {
    key, storage: "multi", kind: "multi", sqlType: null, norm: false, multi: true, sortable: true,
    operators: MULTI_OPS, convertsTo: [],
    parse(input, field, ctx) {
      if (isEmpty(input)) return ok(null);
      const list = Array.isArray(input) ? input : [input];
      if (list.length > 500) return fail(`${field.name} can hold at most 500 values.`);
      const out: string[] = [];
      for (const item of list) {
        const r = resolve(item, field, ctx);
        if (!r.ok) return r;
        if (!out.includes(r.value)) out.push(r.value);
      }
      return ok(out.length ? out : null);
    },
  };
}

const uuidRef = (what: string) => (input: unknown, field: FieldDef): ParseResult<string> =>
  isUuid(input) ? ok(input) : fail(`${field.name} must be a ${what} id.`);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function parseDate(input: unknown, field: FieldDef): ParseResult<string> {
  if (typeof input !== "string" || !DATE_RE.test(input)) return fail(`${field.name} must be a date (YYYY-MM-DD).`);
  if (!isStorableDate(input)) return fail(`${field.name} isn't a real date.`);
  return ok(input);
}

const SPECS: Record<FieldTypeKey, FieldTypeSpec> = {
  text: textSpec("text"),
  long_text: textSpec("long_text"),
  email: textSpec("email", (s, f) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? ok(s.toLowerCase()) : fail(`${f.name} must be an email address.`))),
  phone: textSpec("phone", (s, f) => (/^\+?[0-9 ()./-]{3,32}$/.test(s) ? ok(s) : fail(`${f.name} must be a phone number.`))),
  url: textSpec("url", (s, f) => {
    try {
      const u = new URL(s);
      return u.protocol === "http:" || u.protocol === "https:" ? ok(u.toString()) : fail(`${f.name} must be a web address.`);
    } catch { return fail(`${f.name} must be a web address.`); }
  }),
  number: numberSpec("number"),
  currency: numberSpec("currency", { integer: true }), // Integer minor units
  percent: numberSpec("percent"),
  duration: numberSpec("duration", { min: 0 }),       // Minutes
  rating: numberSpec("rating", { integer: true, min: 0 }),
  status: refSpec("status", (input, field, ctx) => {
    const stages = ctx.stages;
    if (!stages) throw new Error(`status parse for ${field.key} without stages (caller bug)`);
    const hit = stages.find((s) => s.key === input || s.id === input);
    if (!hit) return fail(`"${String(input)}" isn't a stage of ${field.name}.`);
    if (hit.archivedAt && !ctx.allowArchived) return fail(`"${hit.label}" is no longer a stage of ${field.name}.`);
    return ok(hit.id);
  }),
  select: refSpec("select", choiceId),
  multi_select: multiSpec("multi_select", choiceId),
  tags: multiSpec("tags", choiceId),
  checkbox: {
    key: "checkbox", storage: "column", kind: "bool", sqlType: "boolean NOT NULL DEFAULT false", norm: false, multi: false,
    sortable: true, operators: ["eq", "neq"], convertsTo: [],
    parse(input, field) {
      if (input === null || input === undefined) return ok(false);
      if (typeof input !== "boolean") return fail(`${field.name} must be true or false.`);
      return ok(input);
    },
  },
  date: {
    key: "date", storage: "column", kind: "date", sqlType: "date", norm: false, multi: false, sortable: true,
    operators: CMP, convertsTo: [],
    parse(input, field) { return isEmpty(input) ? ok(null) : parseDate(input, field); },
  },
  datetime: {
    key: "datetime", storage: "column", kind: "datetime", sqlType: "timestamptz", norm: false, multi: false, sortable: true,
    operators: CMP, convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const d = input instanceof Date ? input : typeof input === "string" ? new Date(input) : null;
      if (!d || Number.isNaN(d.getTime())) return fail(`${field.name} must be a date and time.`);
      if (!isStorableInstant(d)) return fail(`${field.name} must fall between the years 1 and 9999.`);
      return ok(d.toISOString());
    },
  },
  date_range: {
    key: "date_range", storage: "column", kind: "daterange", sqlType: "daterange", norm: false, multi: false, sortable: true,
    operators: [...CMP, "contains"], convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const v = input as { start?: unknown; end?: unknown };
      if (typeof v !== "object") return fail(`${field.name} must have a start and an end.`);
      const s = parseDate(v.start, field);
      if (!s.ok) return s;
      const e = parseDate(v.end, field);
      if (!e.ok) return e;
      if (e.value < s.value) return fail(`${field.name} must end on or after its start.`);
      return ok({ start: s.value, end: e.value });
    },
  },
  person: refSpec("person", uuidRef("person")),
  people: multiSpec("people", uuidRef("person")),
  team: refSpec("team", uuidRef("team")),
  link: {
    // Sorted by the first READABLE linked record's title.
    key: "link", storage: "link", kind: "link", sqlType: null, norm: false, multi: true, sortable: true,
    operators: LINK_OPS, convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const list = Array.isArray(input) ? input : [input];
      if (!list.every(isUuid)) return fail(`${field.name} must be a list of record ids.`);
      const uniq = [...new Set(list as string[])];
      if (field.options.many === false && uniq.length > 1) return fail(`${field.name} links to one record only.`);
      return ok(uniq.length ? uniq : null);
    },
  },
  dependency: {
    key: "dependency", storage: "link", kind: "link", sqlType: null, norm: false, multi: true, sortable: false,
    operators: LINK_OPS, convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const list = Array.isArray(input) ? input : [input];
      if (!list.every(isUuid)) return fail(`${field.name} must be a list of record ids.`);
      const uniq = [...new Set(list as string[])];
      return ok(uniq.length ? uniq : null);
    },
  },
  file: multiSpec("file", uuidRef("file")),
  signature: {
    key: "signature", storage: "column", kind: "json", sqlType: "jsonb", norm: false, multi: false, sortable: false,
    operators: ["is_empty", "is_not_empty"], convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const v = input as { fileId?: unknown; signedAt?: unknown };
      if (typeof v !== "object" || !isUuid(v.fileId)) return fail(`${field.name} must reference a signature file.`);
      return ok({ fileId: v.fileId, signedAt: typeof v.signedAt === "string" ? v.signedAt : null });
    },
  },
  location: {
    key: "location", storage: "column", kind: "json", sqlType: "jsonb", norm: false, multi: false, sortable: false,
    operators: ["is_empty", "is_not_empty"], convertsTo: [],
    parse(input, field) {
      if (isEmpty(input)) return ok(null);
      const v = input as { lat?: unknown; lng?: unknown; address?: unknown };
      const good = typeof v === "object" && typeof v.lat === "number" && typeof v.lng === "number" &&
        Math.abs(v.lat) <= 90 && Math.abs(v.lng) <= 180;
      if (!good) return fail(`${field.name} must be a latitude and longitude.`);
      if (typeof v.address === "string" && !isStorableText(v.address)) return fail(`${field.name} contains a character that can't be stored.`);
      return ok({ lat: v.lat, lng: v.lng, address: typeof v.address === "string" ? v.address : null });
    },
  },
  button: {
    key: "button", storage: "none", kind: "none", sqlType: null, norm: false, multi: false, sortable: false,
    operators: [], convertsTo: [],
    parse(_input, field) { return fail(`${field.name} is a button and holds no value.`); },
  },
  // Its entries live in `time_entry` and are written only by lib/core/time commands.
  time_tracking: {
    key: "time_tracking", storage: "none", kind: "none", sqlType: null, norm: false, multi: false, sortable: false,
    operators: [], convertsTo: [],
    parse(_input, field) { return fail(`${field.name} is logged through its timer and time entries, not set directly.`); },
  },
  // Text in its canonical form: a time of day "HH:MM" (text order is time order), a country "GB", a palette
  // key "sky", a zone "Europe/London".
  time: oneOfSpec("time", CMP, (s) => parseTimeOfDay(s), "a time of day, such as 09:30 or 2:30 pm"),
  country: oneOfSpec("country", ONE_OF_OPS, parseCountry, "a country, such as GB or United Kingdom"),
  colour: oneOfSpec("colour", ONE_OF_OPS, parseColour, "a colour: grey, orange, yellow, green, teal, blue, indigo, purple or red"),
  world_clock: oneOfSpec("world_clock", ONE_OF_OPS, canonicalZone, "a time zone, such as Europe/London"),
  // A person adds or takes back only their own vote (lib/core/records/commands.ts).
  vote: multiSpec("vote", uuidRef("person")),
  // Written by the record commands, never set.
  changed_by: {
    key: "changed_by", storage: "column", kind: "ref", sqlType: "uuid", norm: false, multi: false, sortable: true,
    operators: REF_OPS, convertsTo: [],
    parse(_input, field) { return fail(`${field.name} records who last changed its columns, and can't be set.`); },
  },
  formula: computedSpec("formula"),
  lookup: computedSpec("lookup"),
  rollup: computedSpec("rollup"),
  // Computed on the `ai` queue (lib/ai/columns).
  ai: computedSpec("ai"),
};

/** Its value kind comes from the field's options: use `specFor(f)`. Never writable through a command. */
function computedSpec(key: FieldTypeKey): FieldTypeSpec {
  return {
    key, storage: "column", kind: "none", sqlType: null, norm: false, multi: false, sortable: true,
    operators: [], convertsTo: [],
    parse(_input, field) { return fail(`${field.name} is calculated and can't be set.`); },
  };
}

export const COMPUTED_TYPES: readonly FieldTypeKey[] = ["formula", "lookup", "rollup", "ai"];
export const isComputedType = (t: FieldTypeKey | string): boolean => (COMPUTED_TYPES as readonly string[]).includes(t);
export const isComputed = (f: Pick<FieldDef, "type">): boolean => isComputedType(f.type);

const RESULT: Record<ComputedResult, Pick<FieldTypeSpec, "kind" | "sqlType" | "norm" | "operators">> = {
  number: { kind: "number", sqlType: "numeric", norm: false, operators: CMP },
  currency: { kind: "integer", sqlType: "bigint", norm: false, operators: CMP }, // Minor units, as a currency field
  text: { kind: "text", sqlType: "text", norm: true, operators: TEXT_OPS },
  date: { kind: "date", sqlType: "date", norm: false, operators: CMP },
  datetime: { kind: "datetime", sqlType: "timestamptz", norm: false, operators: CMP },
  checkbox: { kind: "bool", sqlType: "boolean", norm: false, operators: ["eq", "neq"] },
  // A label column holds one of its own choices, a suggest-assignee column one person.
  label: { kind: "ref", sqlType: "uuid", norm: false, operators: REF_OPS },
  person: { kind: "ref", sqlType: "uuid", norm: false, operators: REF_OPS },
};

/**
 * For a computed field, the entry its result type implies. Every path that reads or writes a value column
 * asks this.
 */
export function specFor(f: Pick<FieldDef, "type" | "options">): FieldTypeSpec {
  const base = fieldType(f.type);
  if (!isComputedType(f.type)) return base;
  const r = RESULT[f.options.resultType ?? "text"];
  return { ...base, ...r };
}

const CONVERSIONS: Partial<Record<FieldTypeKey, FieldTypeKey[]>> = {
  text: ["long_text", "email", "phone", "url", "number", "select", "date"],
  long_text: ["text", "email", "phone", "url", "number"],
  email: ["text", "long_text"], phone: ["text", "long_text"], url: ["text", "long_text"],
  number: ["text", "long_text"],
  select: ["text", "long_text", "multi_select", "tags"],
  multi_select: ["select", "tags"], tags: ["select", "multi_select"],
  date: ["datetime", "text"], datetime: ["date", "text"],
  person: ["people"], people: ["person"],
};
for (const [from, tos] of Object.entries(CONVERSIONS)) SPECS[from as FieldTypeKey].convertsTo = tos!;

export const FIELD_TYPES = Object.keys(SPECS) as FieldTypeKey[];

export function fieldType(key: FieldTypeKey | string): FieldTypeSpec {
  const spec = (SPECS as Record<string, FieldTypeSpec>)[key];
  if (!spec) throw new Error(`Unknown or unavailable field type "${key}"`);
  return spec;
}

export const isFieldType = (v: unknown): v is FieldTypeKey => typeof v === "string" && v in SPECS;

export function validateFieldOptions(
  type: FieldTypeKey,
  raw: unknown,
  mintId: () => string,
): ParseResult<FieldOptions> {
  const o = (raw ?? {}) as Record<string, unknown>;
  if (typeof o !== "object" || Array.isArray(o)) return fail("Field options must be an object.");
  const out: FieldOptions = {};
  if (o.targetBoardIds !== undefined) {
    if (type !== "link" || o.targetObjectTypeId !== undefined || o.inverseOf !== undefined)
      return fail("Only a forward link can use specific boards instead of a target type.");
    if (!Array.isArray(o.targetBoardIds) || !o.targetBoardIds.length || !o.targetBoardIds.every(isUuid))
      return fail("Choose at least one board for this link.");
    out.targetBoardIds = [...new Set(o.targetBoardIds.map((id) => id.toLowerCase()))];
    if (o.sameAccount) return fail("A link limited to one client account needs a single target type.");
  }
  if (type === "select" || type === "multi_select" || type === "tags") {
    const choices = (o.choices ?? []) as Array<Record<string, unknown>>;
    if (!Array.isArray(choices)) return fail("Choices must be a list.");
    const seen = new Set<string>();
    const ids = new Set<string>();
    out.choices = [];
    for (const c of choices) {
      const label = typeof c.label === "string" ? c.label.trim() : "";
      if (!label) return fail("Every choice needs a label.");
      if (seen.has(label.toLowerCase())) return fail(`The choice "${label}" appears twice.`);
      seen.add(label.toLowerCase());
      const colour = c.colour ?? "grey";
      if (!isChipColour(colour)) return fail(`"${String(colour)}" isn't a palette colour.`);
      if (c.id !== undefined && !isUuid(c.id)) return fail("A choice id must be a uuid.");
      const id = (c.id as string | undefined) ?? mintId();
      if (ids.has(id.toLowerCase())) return fail("Each choice needs a different id.");
      ids.add(id.toLowerCase());
      out.choices.push({ id, label, colour, ...(c.archived ? { archived: true } : {}) });
    }
  }
  if (type === "currency") {
    const cur = o.currency ?? "GBP";
    if (typeof cur !== "string" || !isCurrency(cur)) return fail("Currency must be an ISO 4217 code.");
    out.currency = cur;
  }
  if ((type === "number" || type === "percent") && o.decimals !== undefined) {
    if (!Number.isInteger(o.decimals) || (o.decimals as number) < 0 || (o.decimals as number) > 10) return fail("Decimals must be 0–10.");
    out.decimals = o.decimals as number;
  }
  // The columns a "changed by" watches are keys or ids here; addField resolves them against the type.
  if (o.unit !== undefined) {
    if (type !== "number") return fail("Only a number column has a unit.");
    const bad = unitProblem(o.unit);
    if (bad) return fail(bad);
    if (o.unit !== null) out.unit = normaliseUnit(o.unit as NonNullable<FieldOptions["unit"]>);
  }
  if (o.clock !== undefined) {
    if (type !== "time" && type !== "world_clock") return fail("Only a time column has a clock.");
    if (o.clock !== "12h" && o.clock !== "24h") return fail("A time column's clock is 12h or 24h.");
    out.clock = o.clock;
  }
  if (type === "changed_by") {
    const w = o.watch;
    if (!Array.isArray(w) || !w.length || w.length > 50 || !w.every((x) => typeof x === "string" && x.length > 0 && x.length <= 64))
      return fail("A \"changed by\" column watches 1 to 50 columns, by key.");
    out.watch = [...new Set(w as string[])];
  }
  if (type === "rating") {
    const max = o.max ?? 5;
    if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > 10) return fail("A rating's maximum must be 1–10.");
    out.max = max as number;
  }
  if (type === "link" || type === "dependency") {
    if (type === "link" && o.inverseOf !== undefined) {
      if (!isUuid(o.inverseOf)) return fail("inverseOf must be a field id.");
      out.inverseOf = o.inverseOf;
    }
    if (!out.targetBoardIds) {
      if (!isUuid(o.targetObjectTypeId)) return fail("A link needs a target object type.");
      out.targetObjectTypeId = o.targetObjectTypeId;
    }
    if (type === "link") out.many = o.many !== false;
    if (o.sameAccount !== undefined) {
      if (type !== "link") return fail("Only a link can be limited to one client account.");
      if (typeof o.sameAccount !== "boolean") return fail("sameAccount must be true or false.");
      if (o.sameAccount) out.sameAccount = true;
    }
  }
  if (type === "person" || type === "people") {
    if (o.participant !== undefined && typeof o.participant !== "boolean") return fail("participant must be true or false.");
    if (o.participant) out.participant = true;
    // Absent: as participant (lib/core/roles.ts).
    if (o.notifyOnAssign !== undefined && typeof o.notifyOnAssign !== "boolean") return fail("notifyOnAssign must be true or false.");
    if (typeof o.notifyOnAssign === "boolean") out.notifyOnAssign = o.notifyOnAssign;
  }
  return ok(out);
}
