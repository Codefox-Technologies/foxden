import { isDeepStrictEqual } from "node:util";
import {
  CHOICE_TYPES, FIELD_TYPES, FormDefinitionSchema, LIMITS, OPERATORS, OPERATORS_BY_FAMILY, sourceFamily, THEME_PRESETS, validateDefinition,
  type Action, type Condition, type ConditionGroup, type Field, type FieldType, type FormDefinition, type Issue, type Option, type Page, type Screen, type Theme,
} from "@codefoxai/pampas-core";
import type { FileProblem } from "@codefox/shared/mcp/files.ts";
import { formatYamlFile, parseYamlFile, type ValueIssue } from "@codefox/shared/mcp/files-yaml.ts";
import { dedupeKey, deriveKey } from "@/lib/builder/keys";

/**
 * Exact both ways: a default value is left out, so a file read and written back is the same definition. What takes
 * effect at once (the captcha, the embed origins) is not here, because a file saves a draft.
 * Answers are stored under their question's id. With answers in, a question or an option that may be an old one
 * reworded is refused rather than guessed, and so is a new question under an old one's key.
 */

type Path = PropertyKey[];
type Bag = Record<string, unknown>;
/** The file's word, where it sits in the schema object, what it holds, and the default that is left out of the file. */
type Prop = readonly [word: string, at: string, kind: "text" | "number" | "flag" | "texts" | "colour", byDefault?: unknown];

const FIELD_PROPS: readonly Prop[] = [
  ["required", "required", "flag", false],
  ["hint", "hint", "text"],
  ["placeholder", "placeholder", "text"],
  ["allow_other", "allowOther", "flag", false],
  ["shuffle", "randomize", "flag", false],
  ["multiple", "multiple", "flag", false],
  ["dropdown", "layout.dropdown", "flag"],
  ["min_length", "validation.minLength", "number"],
  ["max_length", "validation.maxLength", "number"],
  ["pattern", "validation.regex", "text"],
  ["min", "validation.min", "number"],
  ["max", "validation.max", "number"],
  ["min_date", "validation.minDate", "text"],
  ["max_date", "validation.maxDate", "text"],
  ["min_choices", "validation.minSelections", "number"],
  ["max_choices", "validation.maxSelections", "number"],
  ["accept", "validation.accept", "texts"],
  ["max_files", "validation.maxFiles", "number"],
  ["max_file_bytes", "validation.maxFileBytes", "number"],
  ["max_image_dimension", "validation.maxImageDimension", "number"],
  ["must_be_yes", "validation.mustBeYes", "flag"],
  ["error", "validation.message", "text"],
  ["starts_hidden", "hiddenByDefault", "flag", false],
  ["prefillable", "prefillable", "flag", false],
  ["autocomplete", "autocomplete", "text"],
  ["inputmode", "inputmode", "text"],
  ["side_image", "layout.splitImageUrl", "text"],
];
const SCALE_PROPS: readonly Prop[] = [["min", "min", "number"], ["max", "max", "number"], ["min_label", "minLabel", "text"], ["max_label", "maxLabel", "text"]];
const SCREEN_PROPS: readonly Prop[] = [["title", "title", "text"], ["message", "message", "text"], ["cover", "coverImage", "text"], ["redirect", "redirectUrl", "text"]];
const THEME_PROPS: readonly Prop[] = [
  ["preset", "presetId", "text"],
  ["accent", "accent", "colour"],
  ["on_accent", "onAccent", "colour"],
  ["background", "background", "colour"],
  ["text", "text", "colour"],
  ["border", "border", "colour"],
  ["radius", "radius", "number"],
  ["density", "density", "text"],
  ["font", "fontFamily", "text"],
  ["buttons", "buttonStyle", "text"],
  ["covers", "coverStyle", "text"],
  ["progress", "progressStyle", "text"],
  ["logo", "logo", "text"],
  ["background_image", "backgroundImage", "text"],
  ["css", "customCss", "text", ""],
];
const CLOSING_PROPS: readonly Prop[] = [["after_responses", "responseLimit", "number"], ["at", "closeAt", "text"], ["message", "closedMessage", "text"]];
const EDITING_PROPS: readonly Prop[] = [["enabled", "enabled", "flag", false], ["days", "windowDays", "number", 30]];
const PRIVACY_PROPS: readonly Prop[] = [["url", "url", "text"], ["line", "line", "text"]];

const FIELD_WORDS = ["label", "key", "id", "type", "options", "rows", "columns", "scale", "default", ...FIELD_PROPS.map(([word]) => word)];
const FORM_WORDS = ["name", "welcome", "steps", "fields", "hidden_fields", "variables", "rules", "thank_you", "layout", "theme", "closing", "editing", "privacy", "capture_utm", "language"];

/** Other names for a type that people and models write. */
const TYPE_NAMES: Record<string, FieldType> = {
  text: "short_text", textarea: "long_text", paragraph: "long_text", tel: "phone", link: "url", choice: "select", radio: "select", dropdown: "select",
  checkboxes: "multi_select", boolean: "yes_no", file: "file_upload", upload: "file_upload", heading: "section", nps: "opinion_scale",
};

/** How to say it right, by the schema's code or, for a value of the wrong shape, by the file's word. */
const RIGHT: Record<string, string> = {
  url_scheme: "Use an address that starts with https://.",
  url_invalid: "Use a full address, such as https://example.com/page, or the url upload_form_asset answered for a picture.",
  url_credentials: "Leave the user name and password out of the address.",
  url_too_long: "Keep the address under 2,048 characters.",
  unsafe_regex: "Use a simpler pattern: no backreferences, no lookbehind, and no repeated group that repeats inside.",
  redirect_piped: "Keep the address fixed, and pass answers with redirect_params.",
  key: "Use lower-case letters, digits and _, starting with a letter, 64 at most.",
  id: "Use letters, digits, - and _, 64 at most.",
  min_date: "Write a date as 2027-01-31.",
  max_date: "Write a date as 2027-01-31.",
  at: "Write the time with its zone, such as 2027-01-31T17:00:00Z.",
  accent: 'Write a colour as "#A4604E", in quotes.',
};

const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (word: string) => word.toLowerCase().replace(/[^a-z0-9]/g, "");
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
export const sameValue = (a: unknown, b: unknown): boolean => isDeepStrictEqual(clean(a), clean(b));

function reach(from: Bag, at: string): unknown {
  return at.split(".").reduce<unknown>((v, k) => (isBag(v) ? v[k] : undefined), from);
}
function place(into: Bag, at: string, value: unknown): void {
  const keys = at.split(".");
  const last = keys.pop()!;
  let bag = into;
  for (const k of keys) bag = (bag[k] ??= {}) as Bag;
  bag[last] = value;
}

// ---- A definition, written as a file ---------------------------------------------------------------------------

function propsOut(from: object | undefined, props: readonly Prop[]): Bag {
  const out: Bag = {};
  for (const [word, at, , byDefault] of props) {
    const value = reach((from ?? {}) as Bag, at);
    if (value !== undefined && value !== byDefault) out[word] = value;
  }
  return out;
}

/** `{ id: label }`, or a list where a map would lose something: a picture, a repeated id, or an id a map would reorder. */
function optionsOut(options: readonly Option[]): unknown {
  const ids = options.map((o) => o.id);
  const asMap = options.length > 0 && options.every((o) => o.imageUrl === undefined) && new Set(ids).size === ids.length && !ids.some((id) => /^\d+$/.test(id));
  if (asMap) return Object.fromEntries(options.map((o) => [o.id, o.label]));
  return options.map((o) => ({ id: o.id, label: o.label, ...(o.imageUrl === undefined ? {} : { image: o.imageUrl }) }));
}

function fieldOut(f: Field): Bag {
  return {
    label: f.label,
    key: f.key,
    ...(f.id === f.key ? {} : { id: f.id }),
    type: f.type,
    ...(f.options === undefined ? {} : { options: optionsOut(f.options) }),
    ...(f.rows === undefined ? {} : { rows: optionsOut(f.rows) }),
    ...(f.columns === undefined ? {} : { columns: optionsOut(f.columns) }),
    ...(f.scale === undefined ? {} : { scale: propsOut(f.scale, SCALE_PROPS) }),
    ...propsOut(f, FIELD_PROPS),
    ...(f.defaultValue === undefined ? {} : { default: f.defaultValue }),
  };
}

const screenOut = (s: Screen): Bag => ({ ...propsOut(s, SCREEN_PROPS), ...(s.redirectParams === undefined ? {} : { redirect_params: s.redirectParams }) });

/** A theme that is only one of the built-in looks is its name. */
function themeOut(theme: Partial<Theme>): unknown {
  const out = propsOut(theme, THEME_PROPS);
  const only = Object.keys(out).length === 1 && THEME_PRESETS.some((p) => p.id === out.preset);
  return only ? out.preset : out;
}

function rulesOut(d: FormDefinition): Bag[] {
  const keyOf = new Map(d.fields.map((f) => [f.id, f.key]));
  const field = (id: string) => keyOf.get(id) ?? id;
  const condition = (c: Condition): Bag => {
    const at = c.source.indexOf(":");
    const kind = c.source.slice(0, at);
    const ref = c.source.slice(at + 1);
    const source = kind === "field" ? { field: field(ref) } : kind === "variable" ? { variable: ref } : { hidden_field: ref };
    const none = c.operator === "is_empty" || c.operator === "is_not_empty";
    if (none && c.value === undefined) return { ...source, [c.operator]: true };
    // A comparison with nothing to compare to, or the reverse: written out, so it reads back as it is.
    if (none || c.value === undefined) return { ...source, operator: c.operator, ...(c.value === undefined ? {} : { value: c.value }) };
    return { ...source, [c.operator]: c.value };
  };
  const member = (m: Condition | ConditionGroup): Bag => ("source" in m ? condition(m) : "all" in m ? { all: m.all.map(member) } : { any: m.any.map(member) });
  const action = (a: Action): Bag => {
    if (a.action === "jump") return { jump: a.pageId };
    if (a.action !== "calculate") return { [a.action]: field(a.fieldId) };
    const by = "literal" in a.operand ? a.operand.literal : "field" in a.operand ? { field: field(a.operand.field) } : { variable: a.operand.variable };
    return { calculate: a.variable, [a.op]: by };
  };
  return d.logic.map((rule) => {
    const then = rule.then.map(action);
    const verbs = rule.then.map((a) => a.action);
    // Different simple acts read best as one map; anything repeated, or a sum whose order matters, as a list.
    const asMap = new Set(verbs).size === verbs.length && !verbs.includes("calculate");
    const single = "all" in rule.when && rule.when.all.length === 1 && "source" in rule.when.all[0]!;
    return { id: rule.id, when: single ? condition((rule.when as { all: Condition[] }).all[0]!) : member(rule.when), then: asMap ? Object.assign({}, ...then) : then };
  });
}

/** A definition as it is today: one stored before a property existed has its default filled in. */
export function currentShape(definition: FormDefinition): FormDefinition {
  const read = FormDefinitionSchema.safeParse(definition);
  return read.success ? read.data : definition;
}

/** The file a form reads as. */
export function formFile(form: { name: string; definition: FormDefinition }): string {
  const d = currentShape(form.definition);
  const fieldsOf = (page: Page) => d.fields.filter((f) => f.pageId === page.id).map(fieldOut);
  const only = d.pages.length === 1 ? d.pages[0]! : null;
  const flat = only && only.id === "p1" && only.title === undefined && only.coverImage === undefined;
  const closing = propsOut(d.settings.closing, CLOSING_PROPS);
  const editing = propsOut(d.settings.editing, EDITING_PROPS);
  const privacy = propsOut(d.settings.privacy, PRIVACY_PROPS);
  const theme = themeOut(d.theme);
  return formatYamlFile({
    name: form.name,
    ...(d.screens.welcome ? { welcome: screenOut(d.screens.welcome) } : {}),
    ...(flat
      ? { fields: fieldsOf(only) }
      : { steps: d.pages.map((p) => ({ id: p.id, ...(p.title === undefined ? {} : { title: p.title }), ...(p.coverImage === undefined ? {} : { cover: p.coverImage }), fields: fieldsOf(p) })) }),
    ...(d.hiddenFields.length ? { hidden_fields: d.hiddenFields } : {}),
    ...(d.variables.length
      ? { variables: d.variables.map((v) => ({ name: v.name, ...((typeof v.initial === "number") === (v.type === "number") ? {} : { type: v.type }), start: v.initial })) }
      : {}),
    ...(d.logic.length ? { rules: rulesOut(d) } : {}),
    thank_you: screenOut(d.screens.thankYou),
    ...(d.layout === "classic" ? {} : { layout: d.layout }),
    ...(isBag(theme) && Object.keys(theme).length === 0 ? {} : { theme }),
    ...(Object.keys(closing).length ? { closing } : {}),
    ...(Object.keys(editing).length ? { editing } : {}),
    ...(Object.keys(privacy).length ? { privacy } : {}),
    ...(d.settings.captureUtm ? {} : { capture_utm: false }),
    ...(d.settings.locale === "en" ? {} : { language: d.settings.locale }),
  });
}

// ---- A file, read as a definition -------------------------------------------------------------------------------

interface Given {
  value: unknown;
  path: Path;
}

/** One reading of one file: the mistakes found so far, and where each part of the definition was written. */
class Reading {
  readonly issues: ValueIssue[] = [];
  private readonly written = new Map<string, Path>();

  fail(path: Path, message: string): void {
    this.issues.push({ path, message });
  }

  /** `at` (a path in the definition) was written at `path` in the file. */
  wrote(at: string, path: Path): void {
    this.written.set(at, path);
  }

  /** The place in the file for a path in the definition: its own, or the nearest part it belongs to. */
  placeOf(at: string): Path {
    const keys = at.split(".");
    for (let n = keys.length; n > 0; n--) {
      const path = this.written.get(keys.slice(0, n).join("."));
      if (path) return path;
    }
    return [];
  }

  /** The named parts of a map, whatever case or dashes they were written with; a name nobody knows is a mistake. */
  open(value: unknown, path: Path, what: string, words: readonly string[], also: Readonly<Record<string, string>> = {}): Record<string, Given> | null {
    if (!isBag(value)) {
      this.fail(path, `${what} is written as lines of "name: value": ${words.join(", ")}.`);
      return null;
    }
    const out: Record<string, Given> = {};
    for (const [key, v] of Object.entries(value)) {
      const word = words.find((w) => plain(w) === plain(key)) ?? also[plain(key)];
      if (!word) this.fail([...path, key], `${what} has no "${key}".${nearest(key, words)} It takes ${words.join(", ")}.`);
      else if (out[word]) this.fail([...path, key], `"${word}" is given twice. Keep one.`);
      else if (v === null && word !== "default" && word !== "value" && !isOperator(word)) this.fail([...path, key], `Nothing follows "${key}:". Write its value (in quotes when it starts with #), or leave the line out.`);
      else out[word] = { value: v, path: [...path, key] };
    }
    return out;
  }

  /** Whether there are already as many mistakes as an answer lists, so one more need not be put into words. */
  get full(): boolean {
    return this.issues.length >= 20;
  }

  /** Whether `count` is at most `max`. Asked before an id is made for any of them: ids for ten thousand hold up the whole process. */
  fits(count: number, max: number, path: Path, what: string): boolean {
    if (count > max) this.fail(path, `${count} ${what} is too many: ${max} at most.`);
    return count <= max;
  }

  list(given: Given | undefined, what: string): Given[] {
    if (!given) return [];
    if (!Array.isArray(given.value)) {
      this.fail(given.path, `${what} is a list: one "- " for each.`);
      return [];
    }
    return given.value.map((value, i) => ({ value, path: [...given.path, i] }));
  }

  text(given: Given): string | undefined {
    if (typeof given.value === "string") return given.value;
    if (Number.isSafeInteger(given.value)) return String(given.value);
    this.fail(given.path, "Write words here, in quotes when they look like a number, a list or true.");
    return undefined;
  }

  /** One value of the kind a `Prop` holds; undefined after a mistake. */
  one(given: Given, kind: Prop[2]): unknown {
    const v = given.value;
    switch (kind) {
      case "text":
      case "colour":
        return this.text(given);
      case "number":
        if (typeof v === "number") return v;
        return this.fail(given.path, "Write a number here, such as 10."), undefined;
      case "flag":
        if (typeof v === "boolean") return v;
        if (v === "yes" || v === "no") return v === "yes";
        return this.fail(given.path, "Write true or false here."), undefined;
      case "texts": {
        const list = typeof v === "string" ? [v] : v;
        if (Array.isArray(list) && list.every((x) => typeof x === "string")) return list;
        return this.fail(given.path, 'Write a list of words here, such as ["application/pdf", "image/*"].'), undefined;
      }
    }
  }

  /** Every `Prop` that was given, placed in `into`. */
  props(given: Record<string, Given>, props: readonly Prop[], into: Bag, at: string): void {
    for (const [word, to, kind] of props) {
      const g = given[word];
      if (!g) continue;
      this.wrote(`${at}.${to}`, g.path);
      const value = this.one(g, kind);
      if (value !== undefined) place(into, to, value);
    }
  }
}

const isOperator = (word: string) => (OPERATORS as readonly string[]).includes(word);

function nearest(word: string, words: readonly string[]): string {
  const close = words.find((w) => plain(w).startsWith(plain(word).slice(0, 4)) || (plain(word).length > 3 && plain(w).includes(plain(word))));
  return close ? ` Did you mean ${close}?` : "";
}

/** The schema's own names for these words, so a file written with them reads too. */
const schemaNames = (props: readonly Prop[]): Record<string, string> => Object.fromEntries(props.map(([word, at]) => [plain(at.split(".").at(-1)!), word]));

const FIELD_ALSO = { ...schemaNames(FIELD_PROPS), question: "label", choices: "options", help: "hint", description: "hint", defaultvalue: "default" };

/** Options, rows or columns: words alone, `{ id: words }`, or a list of `{ id, label, image }`. `was` keeps the ids of words that did not change. */
function readOptions(r: Reading, given: Given, was: readonly Option[], at: string, answered: boolean): Option[] {
  r.wrote(at, given.path);
  const out: Option[] = [];
  const size = Array.isArray(given.value) ? given.value.length : isBag(given.value) ? Object.keys(given.value).length : 0;
  if (!r.fits(size, LIMITS.optionsPerField, given.path, String(given.path.at(-1)))) return out;
  const taken = new Set<string>();
  const used = new Set(was.map((o) => o.id));
  const unnamed: Array<{ label: string; id: string; path: Path }> = [];
  const add = (label: string, id: string | undefined, imageUrl: string | undefined, path: Path) => {
    const known = was.find((o) => o.label === label && !taken.has(o.id))?.id;
    const made = id ?? known ?? dedupeKey(label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || `option_${out.length + 1}`, used);
    taken.add(made);
    used.add(made);
    if (!id && !known) unnamed.push({ label, id: made, path });
    r.wrote(`${at}.${out.length}`, path);
    out.push({ id: made, label, ...(imageUrl === undefined ? {} : { imageUrl }) });
  };
  if (isBag(given.value)) {
    const number = Object.keys(given.value).find((id) => /^\d+$/.test(id));
    if (number) {
      r.fail([...given.path, number], `An id that is a number needs the longer form, which keeps the order: - { id: "${number}", label: ... }.`);
      return out;
    }
    for (const [id, value] of Object.entries(given.value)) {
      const label = r.text({ value, path: [...given.path, id] });
      if (label !== undefined) add(label, id, undefined, [...given.path, id]);
    }
    return out;
  }
  for (const item of r.list(given, "This")) {
    if (!isBag(item.value)) {
      const label = r.text(item);
      if (label !== undefined) add(label, undefined, undefined, item.path);
      continue;
    }
    const parts = r.open(item.value, item.path, "An option", ["id", "label", "image"], { imageurl: "image" });
    if (!parts) continue;
    if (!parts.label) r.fail(item.path, "An option needs its words: label.");
    else add(r.text(parts.label) ?? "", parts.id && r.text(parts.id), parts.image && r.text(parts.image), item.path);
  }
  const lost = answered ? was.filter((o) => !taken.has(o.id)) : [];
  if (lost.length > 0) {
    for (const o of unnamed) {
      r.fail(o.path, `This form has answers, and "${o.label}" has no id. If it is ${lost.slice(0, 5).map((l) => `"${l.label}" (${l.id})`).join(" or ")} reworded, give it that id so its answers stay with it: - { id: ${lost[0]!.id}, label: ... }. If it is new, give it an id of its own, such as ${o.id}.`);
    }
  }
  return out;
}

function readType(r: Reading, given: Given | undefined, parts: Record<string, Given>): { type: FieldType; dropdown?: true } {
  if (!given) return { type: parts.rows || parts.columns ? "matrix" : parts.options ? "select" : parts.scale ? "opinion_scale" : "short_text" };
  const said = plain(String(given.value));
  const type = FIELD_TYPES.find((t) => plain(t) === said) ?? TYPE_NAMES[said];
  if (!type) r.fail(given.path, `"${String(given.value)}" is not a type.${nearest(said, FIELD_TYPES)} The types are ${FIELD_TYPES.join(", ")}.`);
  return { type: type ?? "short_text", ...(said === "dropdown" ? { dropdown: true as const } : {}) };
}

interface Draft {
  parts: Record<string, Given>;
  path: Path;
  pageId: string;
  label: string;
  type: FieldType;
  dropdown?: true;
  key?: string;
  id?: string;
}

/**
 * A new question takes no id or key another question has or had: `gone` are published questions that were taken out,
 * whose answers are still under theirs.
 */
function matchFields(r: Reading, drafts: readonly Draft[], was: readonly Field[], answered: boolean, gone: readonly Field[]): Array<{ id: string; key: string; was: Field | null }> {
  const free = new Set(was);
  const found = new Map<Draft, Field>();
  const claim = (d: Draft, f: Field | undefined) => {
    if (!f || found.has(d)) return;
    found.set(d, f);
    free.delete(f);
  };
  const unclaimed = (test: (f: Field) => boolean) => [...free].find(test);
  for (const d of drafts) if (d.id) claim(d, unclaimed((f) => f.id === d.id));
  for (const d of drafts) if (d.key && !d.id) claim(d, unclaimed((f) => f.key === d.key));
  for (const d of drafts) if (!d.id && !found.has(d)) claim(d, unclaimed((f) => f.label.trim() === d.label.trim() && (!d.key || f.type === d.type)));
  for (const d of drafts) if (!d.id && !d.key && !found.has(d)) claim(d, unclaimed((f) => f.key === deriveKey(d.label)));

  const away = new Set(gone);
  const ids = new Set([...[...was, ...gone].map((f) => f.id), ...drafts.flatMap((d) => (d.id ? [d.id] : []))]);
  const keys = new Set([...[...was, ...gone].map((f) => f.key), ...drafts.flatMap((d) => (d.key ? [d.key] : []))]);
  const lost = [...free].filter((f) => f.type !== "statement" && f.type !== "section");
  return drafts.map((d) => {
    const same = found.get(d) ?? null;
    if (same) return { id: same.id, key: d.key ?? same.key, was: same };
    const back = [...away].find((f) => (d.id ? f.id === d.id && f.key === d.key : (!d.key || f.key === d.key) && f.label.trim() === d.label.trim() && f.type === d.type));
    if (back) {
      away.delete(back);
      return { id: back.id, key: back.key, was: back };
    }
    const old = gone.find((f) => f.key === d.key || f.id === d.id);
    if (old) {
      const word = old.key === d.key ? "key" : "id";
      r.fail(d.parts[word]!.path, `The ${word} "${old[word]}" is of a question that was taken out, "${old.label}", and its answers are kept under it. For a new question, use another ${word}. If this is that question coming back, give it both: id: ${old.id} and key: ${old.key}.`);
    }
    if (answered && !d.key && lost.length > 0) {
      r.fail(d.path, `This form has answers, and this question has no key. If it is ${lost.map((f) => `"${f.key}"`).join(" or ")} reworded, give it that key so its answers stay with it. If it is new, give it a key of its own.`);
    }
    const key = d.key ?? dedupeKey(deriveKey(d.label), keys);
    keys.add(key);
    const id = d.id ?? dedupeKey(key, ids);
    ids.add(id);
    return { id, key, was: null };
  });
}

/** The steps and their questions. Without steps, the questions are the form's one step. */
function readSteps(r: Reading, top: Record<string, Given>, was: FormDefinition | null, answered: boolean, gone: readonly Field[]): { pages: Page[]; fields: Field[] } {
  if (top.steps && top.fields) r.fail(top.fields.path, "Put each question under a step's fields, or leave steps out and list them all here.");
  const pages: Page[] = [];
  const questions: Array<Given & { pageId: string }> = [];
  if (top.steps) {
    const free = new Set(was?.pages);
    const given = r.list(top.steps, "steps");
    const steps = (r.fits(given.length, LIMITS.fields, top.steps.path, "steps") ? given : []).map((step, i) => ({ step, i, parts: r.open(step.value, step.path, "A step", ["id", "title", "cover", "fields"], { coverimage: "cover" }) ?? {} }));
    const title = (parts: Record<string, Given>) => (parts.title ? r.text(parts.title) : undefined);
    const named = new Set(steps.flatMap(({ parts }) => (typeof parts.id?.value === "string" ? [parts.id.value] : [])));
    const used = new Set([...named, ...(was?.pages.map((p) => p.id) ?? [])]);
    for (const { step, i, parts } of steps) {
      const words = title(parts);
      let id = parts.id && r.text(parts.id);
      if (!id) {
        const same = [...free].find((p) => !named.has(p.id) && p.title === words && (words !== undefined || was!.pages.indexOf(p) === i));
        id = same?.id ?? dedupeKey(words ? deriveKey(words) : `p${i + 1}`, used);
        used.add(id);
        if (same) free.delete(same);
      }
      const cover = parts.cover && r.text(parts.cover);
      if (pages.some((p) => p.id === id)) r.fail(parts.id?.path ?? step.path, `The step id "${id}" is used twice.`);
      r.wrote(`pages.${pages.length}`, step.path);
      if (parts.cover) r.wrote(`pages.${pages.length}.coverImage`, parts.cover.path);
      pages.push({ id, ...(words === undefined ? {} : { title: words }), ...(cover === undefined ? {} : { coverImage: cover }) });
      questions.push(...r.list(parts.fields, "fields").map((g) => ({ ...g, pageId: id! })));
    }
    if (given.length === 0) r.fail(top.steps.path, "Give at least one step, or list the questions under fields.");
  } else {
    pages.push({ id: was?.pages.length === 1 ? was.pages[0]!.id : "p1" });
    questions.push(...r.list(top.fields, "fields").map((g) => ({ ...g, pageId: pages[0]!.id })));
  }

  if (!r.fits(questions.length, LIMITS.fields, (top.steps ?? top.fields)?.path ?? [], "questions")) return { pages, fields: [] };
  const drafts = questions.flatMap((q): Draft[] => {
    // A question that is only its words.
    const parts = typeof q.value === "string" ? { label: { value: q.value, path: q.path } } : r.open(q.value, q.path, "A question", FIELD_WORDS, FIELD_ALSO);
    if (!parts) return [];
    if (!parts.label) r.fail(q.path, "A question needs its words: label.");
    return [{
      parts, path: q.path, pageId: q.pageId, label: (parts.label && r.text(parts.label)) ?? "", ...readType(r, parts.type, parts),
      key: parts.key && r.text(parts.key), id: parts.id && r.text(parts.id),
    }];
  });
  const seen = new Map<string, Path>();
  for (const d of drafts) {
    if (d.key && seen.has(d.key)) r.fail(d.parts.key!.path, `The key "${d.key}" is used twice. Each question has its own.`);
    if (d.key) seen.set(d.key, d.path);
  }
  const identity = matchFields(r, drafts, was?.fields ?? [], answered, gone);
  const fields = drafts.map((d, i) => {
    const { id, key, was: before } = identity[i]!;
    const at = `fields.${i}`;
    r.wrote(at, d.path);
    for (const word of ["label", "key", "id", "type"] as const) if (d.parts[word]) r.wrote(`${at}.${word}`, d.parts[word]!.path);
    const field: Bag = { id, key, type: d.type, label: d.label, pageId: d.pageId, ...(d.dropdown ? { layout: { dropdown: true } } : {}) };
    for (const word of ["options", "rows", "columns"] as const) {
      if (d.parts[word]) field[word] = readOptions(r, d.parts[word]!, before?.[word] ?? [], `${at}.${word}`, answered);
    }
    if (d.parts.scale) {
      const scale: Bag = {};
      const parts = r.open(d.parts.scale.value, d.parts.scale.path, "A scale", SCALE_PROPS.map(([word]) => word), schemaNames(SCALE_PROPS));
      r.wrote(`${at}.scale`, d.parts.scale.path);
      if (parts) r.props(parts, SCALE_PROPS, scale, `${at}.scale`);
      field.scale = scale;
    }
    r.props(d.parts, FIELD_PROPS, field, at);
    if (d.parts.default) field.defaultValue = d.parts.default.value;
    return field as unknown as Field;
  });
  return { pages, fields };
}

function readScreen(r: Reading, given: Given, at: string): Screen {
  r.wrote(at, given.path);
  if (typeof given.value === "string") return { title: given.value };
  const screen: Bag = {};
  const parts = r.open(given.value, given.path, "A screen", [...SCREEN_PROPS.map(([word]) => word), "redirect_params"], schemaNames(SCREEN_PROPS));
  if (!parts) return screen;
  r.props(parts, SCREEN_PROPS, screen, at);
  const params = parts.redirect_params;
  if (params) {
    r.wrote(`${at}.redirectParams`, params.path);
    if (!isBag(params.value)) r.fail(params.path, "redirect_params is written as lines of \"parameter: question's key\".");
    else {
      for (const name of Object.keys(params.value)) r.wrote(`${at}.redirectParams.${name}`, [...params.path, name]);
      screen.redirectParams = params.value;
    }
  }
  return screen;
}

/** A theme: a built-in look or a saved one by name, or its own values. */
function readTheme(r: Reading, given: Given, saved: ReadonlyMap<string, Theme>): Bag {
  r.wrote("theme", given.path);
  if (typeof given.value === "string") {
    const name = given.value.trim();
    const look = THEME_PRESETS.find((p) => plain(p.id) === plain(name));
    if (look) return { presetId: look.id };
    const own = [...saved].find(([key]) => plain(key) === plain(name))?.[1];
    if (own) return { ...own };
    r.fail(given.path, `No theme is called "${name}". Use ${THEME_PRESETS.map((p) => p.id).join(", ")}, a theme in /pampas/themes, or the theme's own values.`);
    return {};
  }
  const theme: Bag = {};
  const parts = r.open(given.value, given.path, "A theme", THEME_PROPS.map(([word]) => word), schemaNames(THEME_PROPS));
  if (parts) r.props(parts, THEME_PROPS, theme, "theme");
  return theme;
}

const CONDITION_WORDS = ["field", "variable", "hidden_field", "operator", "value", ...OPERATORS];
const SUM_OPS = ["set", "add", "subtract", "multiply", "divide"] as const;
const ACTION_WORDS = ["show", "hide", "require", "jump", "calculate", ...SUM_OPS];

function readRules(r: Reading, given: Given | undefined, fields: readonly Field[]): unknown[] {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  /** The id a rule means by a question's key. A key nobody has is a mistake; an id is taken as it is. */
  const fieldId = (g: Given): string => {
    const said = String(g.value);
    const field = byKey.get(said) ?? fields.find((f) => f.id === said);
    if (!field && !r.full) r.fail(g.path, `No question has the key "${said}".${nearest(said, [...byKey.keys()])} The keys are ${[...byKey.keys()].join(", ") || "none yet"}.`);
    return field?.id ?? said;
  };
  /** What a condition compares to: an option may be named by its words, and yes or no is a yes_no's true or false. */
  const compared = (value: unknown, source: string): unknown => {
    const field = source.startsWith("field:") ? fields.find((f) => f.id === source.slice(6)) : undefined;
    if (field?.type === "yes_no") return value === "yes" ? true : value === "no" ? false : value;
    if (!field || !CHOICE_TYPES.includes(field.type)) return value;
    const id = (v: unknown) => (field.options?.some((o) => o.id === v) ? v : (field.options?.find((o) => o.label === v)?.id ?? v));
    return Array.isArray(value) ? value.map(id) : id(value);
  };
  const condition = (g: Given, at: string): Bag => {
    const parts = r.open(g.value, g.path, "A condition", CONDITION_WORDS);
    if (!parts) return {};
    r.wrote(at, g.path);
    const sources = (["field", "variable", "hidden_field"] as const).filter((word) => parts[word]);
    const ops = OPERATORS.filter((op) => parts[op]);
    if (sources.length !== 1) return r.fail(g.path, "A condition is about one thing: field (a question's key), variable or hidden_field."), {};
    if (ops.length + (parts.operator ? 1 : 0) !== 1) return r.fail(g.path, `A condition has one comparison: ${OPERATORS.join(", ")}.`), {};
    const from = parts[sources[0]!]!;
    const source = sources[0] === "field" ? `field:${fieldId(from)}` : `${sources[0] === "variable" ? "variable" : "hidden"}:${String(from.value)}`;
    r.wrote(`${at}.source`, from.path);
    if (parts.operator) {
      r.wrote(`${at}.operator`, parts.operator.path);
      if (parts.value) r.wrote(`${at}.value`, parts.value.path);
      return { source, operator: parts.operator.value, ...(parts.value ? { value: compared(parts.value.value, source) } : {}) };
    }
    const op = ops[0]!;
    r.wrote(`${at}.operator`, parts[op]!.path);
    r.wrote(`${at}.value`, parts[op]!.path);
    if (op === "is_empty" || op === "is_not_empty") return { source, operator: op };
    return { source, operator: op, value: compared(parts[op]!.value, source) };
  };
  const isGroup = (v: unknown): v is Bag => isBag(v) && Object.keys(v).length === 1 && ("all" in v || "any" in v);
  const member = (g: Given, at: string): Bag => (isGroup(g.value) ? group(g, at) : condition(g, at));
  const group = (g: Given, at: string): Bag => {
    if (Array.isArray(g.value)) return { all: r.list(g, "when").map((m, i) => member(m, `${at}.all.${i}`)) };
    if (!isGroup(g.value)) return { all: [condition(g, `${at}.all.0`)] };
    const how = "all" in g.value ? "all" : "any";
    return { [how]: r.list({ value: g.value[how], path: [...g.path, how] }, how).map((m, i) => member(m, `${at}.${how}.${i}`)) };
  };
  const actions = (g: Given): Array<{ act: Bag; path: Path }> => {
    if (Array.isArray(g.value)) return r.list(g, "then").flatMap(actions);
    const parts = r.open(g.value, g.path, "What a rule does", ACTION_WORDS, { goto: "jump", variable: "calculate" });
    if (!parts) return [];
    if (parts.calculate) {
      const op = SUM_OPS.filter((word) => parts[word]);
      if (op.length !== 1 || Object.keys(parts).length !== 2) return r.fail(g.path, `calculate goes with one sum, on its own: { calculate: total, add: 5 }. The sums are ${SUM_OPS.join(", ")}.`), [];
      const by = parts[op[0]!]!;
      const from = isBag(by.value) ? r.open(by.value, by.path, "The amount", ["field", "variable"]) : null;
      const operand = from?.field ? { field: fieldId(from.field) } : from?.variable ? { variable: from.variable.value } : { literal: by.value };
      return [{ act: { action: "calculate", variable: parts.calculate.value, op: op[0], operand }, path: g.path }];
    }
    return Object.entries(parts).flatMap(([verb, target]) => {
      if ((SUM_OPS as readonly string[]).includes(verb)) return r.fail(target.path, `${verb} needs the variable it changes: { calculate: total, ${verb}: 5 }.`), [];
      return (Array.isArray(target.value) ? r.list(target, verb) : [target]).map((t) => ({
        act: verb === "jump" ? { action: "jump", pageId: String(t.value) } : { action: verb, fieldId: fieldId(t) },
        path: t.path,
      }));
    });
  };
  const rules = r.list(given, "rules").map((g) => ({ g, parts: r.open(g.value, g.path, "A rule", ["id", "when", "then"]) ?? {} }));
  const ids = new Set(rules.flatMap(({ parts }) => (typeof parts.id?.value === "string" ? [parts.id.value] : [])));
  return rules.map(({ g, parts }, i) => {
    const at = `logic.${i}`;
    r.wrote(at, g.path);
    if (!parts.when || !parts.then) r.fail(g.path, "A rule has when (what is true) and then (what happens).");
    const id = parts.id ? r.text(parts.id) : dedupeKey(`rule_${i + 1}`, ids);
    if (id) ids.add(id);
    const then = parts.then ? actions(parts.then) : [];
    then.forEach((a, j) => r.wrote(`${at}.then.${j}`, a.path));
    return { id, when: parts.when ? group(parts.when, `${at}.when`) : { all: [] }, then: then.map((a) => a.act) };
  });
}

/** `closing`, `editing` or `privacy`. */
function readPart(r: Reading, given: Given | undefined, what: string, props: readonly Prop[], at: string): Bag {
  const out: Bag = {};
  if (!given) return out;
  r.wrote(at, given.path);
  const parts = r.open(given.value, given.path, what, props.map(([word]) => word), schemaNames(props));
  if (parts) r.props(parts, props, out, at);
  return out;
}

const words = (list: readonly string[]) => list.join(", ") || "none yet";

/** What to write instead, where that takes knowing the form. */
function instead(issue: Issue, d: FormDefinition): string | null {
  const step = (from: unknown, k: string) => (typeof from === "object" && from !== null ? (from as Bag)[k] : undefined);
  const condition = issue.path.split(".").slice(0, -1).reduce<unknown>(step, d) as Condition | undefined;
  switch (issue.code) {
    case "unknown_page": return `No step has that id. The steps are ${words(d.pages.map((p) => p.id))}.`;
    case "unknown_key": return `No question has that key. The keys are ${words(d.fields.map((f) => f.key))}.`;
    case "unknown_variable": return "No variable has that name. Give it one under variables: - { name: total, start: 0 }.";
    case "unknown_hidden": return "No hidden field has that name. List it under hidden_fields.";
    case "options_required": return "This type needs options: [First, Second].";
    case "matrix_shape": return "A matrix needs rows and columns, each a list of words.";
    case "unknown_option": {
      const field = d.fields.find((f) => `field:${f.id}` === condition?.source);
      return `That is not one of the question's options. They are ${words((field?.options ?? []).map((o) => `${o.id} (${o.label})`))}.`;
    }
    case "operator_type_mismatch": {
      const family = condition && sourceFamily(d, condition.source);
      return `${condition?.operator} does not work on this. Use ${words(family ? OPERATORS_BY_FAMILY[family] : OPERATORS)}.`;
    }
    default: return null;
  }
}

/** What the schema found wrong, said for the file: where it is written, and what would be right. */
function schemaIssue(r: Reading, issue: Issue, definition?: FormDefinition): ValueIssue {
  const path = r.placeOf(issue.path);
  const known = definition && instead(issue, definition);
  if (known) return { path, message: known };
  const word = String(path.at(-1) ?? "");
  const colour = THEME_PROPS.some(([w, , kind]) => w === word && kind === "colour");
  const right = RIGHT[issue.code] ?? RIGHT[colour ? "accent" : word];
  // zod says "Invalid" of a pattern or a choice between shapes, and nothing more.
  const said = /^Invalid( input)?$/.test(issue.message) ? "" : `${issue.message[0]?.toUpperCase()}${issue.message.slice(1).replace(/\.$/, "")}.`;
  return { path, message: [said, right].filter(Boolean).join(" ") || "This does not fit here. The folder's README.md says what does." };
}

interface FormBase {
  name: string;
  definition: FormDefinition;
  /** Whether anyone has answered it for real: its questions' keys are then fixed. */
  answered: boolean;
  /** Questions a published version had and this definition does not, when it is answered: their answers are kept. */
  gone?: readonly Field[];
}

type FormReading =
  | { ok: true; name: string | null; definition: FormDefinition; pathOf: (fieldId: string) => FileProblem[] }
  | { ok: false; problems: FileProblem[] };

/** Read a form's file. `base` is the form it changes, or null for a new one; `themes` are the saved ones, by name. */
export function readFormFile(text: string, base: FormBase | null, opts: { themes: ReadonlyMap<string, Theme>; dev: boolean }): FormReading {
  const file = parseYamlFile(text);
  if (!file.ok) return file;
  const r = new Reading();
  const failed = (): FormReading => ({ ok: false, problems: file.problems(r.issues) });
  const top = r.open(file.value, [], "A form", FORM_WORDS, { pages: "steps", logic: "rules", hidden: "hidden_fields", thanks: "thank_you", locale: "language", captureutm: "capture_utm", questions: "fields" });
  if (!top) return failed();

  const was = base ? currentShape(base.definition) : null;
  const name = top.name ? (r.text(top.name)?.trim() ?? "") : null;
  if (name === "") r.fail(top.name!.path, "Give the form a name.");
  const { pages, fields } = readSteps(r, top, was, base?.answered ?? false, base?.gone ?? []);
  const closing = readPart(r, top.closing, "closing", CLOSING_PROPS, "settings.closing");
  // The schema keeps UTC; a time given with another zone is the same moment.
  if (typeof closing.closeAt === "string" && /[+-]\d{2}:?\d{2}$/.test(closing.closeAt) && !Number.isNaN(Date.parse(closing.closeAt))) closing.closeAt = new Date(closing.closeAt).toISOString();
  const one = (word: string, at: string, kind: Prop[2]): Bag => {
    const g = top[word];
    if (!g) return {};
    r.wrote(at, g.path);
    const value = r.one(g, kind);
    return value === undefined ? {} : { [at.split(".").at(-1)!]: value };
  };
  if (top.hidden_fields) r.wrote("hiddenFields", top.hidden_fields.path);
  const variables = r.list(top.variables, "variables").map((g, i) => {
    r.wrote(`variables.${i}`, g.path);
    const parts = r.open(g.value, g.path, "A variable", ["name", "type", "start"], { initial: "start" }) ?? {};
    const initial = parts.start?.value ?? 0;
    return { name: parts.name?.value, type: parts.type?.value ?? (typeof initial === "number" ? "number" : "text"), initial };
  });
  const definition = {
    schemaVersion: 1,
    pages,
    fields,
    logic: readRules(r, top.rules, fields),
    variables,
    hiddenFields: top.hidden_fields ? (r.one(top.hidden_fields, "texts") ?? []) : [],
    screens: { ...(top.welcome ? { welcome: readScreen(r, top.welcome, "screens.welcome") } : {}), thankYou: top.thank_you ? readScreen(r, top.thank_you, "screens.thankYou") : { title: "Thanks" } },
    ...one("layout", "layout", "text"),
    theme: top.theme ? readTheme(r, top.theme, opts.themes) : {},
    settings: {
      closing,
      editing: readPart(r, top.editing, "editing", EDITING_PROPS, "settings.editing"),
      privacy: readPart(r, top.privacy, "privacy", PRIVACY_PROPS, "settings.privacy"),
      ...one("capture_utm", "settings.captureUtm", "flag"),
      ...one("language", "settings.locale", "text"),
    },
  };
  if (r.issues.length) return failed();
  const checked = validateDefinition(definition, { dev: opts.dev });
  if (!checked.ok) {
    r.issues.push(...checked.issues.map((issue) => schemaIssue(r, issue, definition as unknown as FormDefinition)));
    return failed();
  }
  const places = new Map(checked.definition.fields.map((f, i) => [f.id, r.placeOf(`fields.${i}.key`)]));
  return {
    ok: true,
    name,
    definition: { ...checked.definition, fields: inStoredOrder(checked.definition, was) },
    pathOf: (fieldId) => file.problems([{ path: places.get(fieldId) ?? [], message: "" }]),
  };
}

function inStoredOrder(d: FormDefinition, was: FormDefinition | null): Field[] {
  const places = (def: FormDefinition) => def.pages.map((p) => def.fields.filter((f) => f.pageId === p.id).map((f) => f.id));
  if (!was || !isDeepStrictEqual([d.pages.map((p) => p.id), places(d)], [was.pages.map((p) => p.id), places(was)])) return d.fields;
  const byId = new Map(d.fields.map((f) => [f.id, f]));
  return was.fields.map((f) => byId.get(f.id)!);
}

/** Read a saved theme's file: its name and its values. */
export function readThemeFile(text: string): { ok: true; name: string | null; theme: Bag; issue: (issue: ValueIssue) => FileProblem[] } | { ok: false; problems: FileProblem[] } {
  const file = parseYamlFile(text);
  if (!file.ok) return file;
  const r = new Reading();
  const words = ["name", ...THEME_PROPS.map(([word]) => word)];
  const parts = r.open(file.value, [], "A theme", words, schemaNames(THEME_PROPS));
  const theme: Bag = {};
  if (parts) r.props(parts, THEME_PROPS, theme, "theme");
  const name = parts?.name ? (r.text(parts.name) ?? null) : null;
  if (r.issues.length) return { ok: false, problems: file.problems(r.issues) };
  return { ok: true, name, theme, issue: (issue) => file.problems([schemaIssue(r, { path: ["theme", ...issue.path.map(String)].join("."), code: "invalid", message: issue.message })]) };
}

/** The file a saved theme reads as. */
export const themeFile = (saved: { name: string; theme: Theme }): string => formatYamlFile({ name: saved.name, ...propsOut(saved.theme, THEME_PROPS) });
