/**
 * Setting a doc's front matter properties (`edit_page`'s `set_properties`, design §12, release 3): each named
 * top-level key written, replaced or (with null) taken out, and every other line of the block left exactly as it
 * was. Read line by line and never evaluated, as the links index and the reading view read it
 * (lib/links/parse.ts, lib/editor/extensions.ts' `frontmatterRows`): a key is a line `key: value` at the left
 * edge, and its value runs on through the indented lines and list items after it.
 *
 * Written as `link_pages` writes a typed link: a plain word as it is, anything else double-quoted (a `[[link]]`
 * among it: `owner: "[[Head of sales]]"`), a list as a block of `  - ` items.
 */

export type PropertyScalar = string | number | boolean;
export type PropertyValue = PropertyScalar | PropertyScalar[] | null;

export type PropertiesSet = { ok: true; markdown: string } | { ok: false; message: string };

/** A key as the front matter's readers find one. */
export const PROPERTY_KEY = /^[A-Za-z0-9_][\w .-]*$/;
const KEY_LINE = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*))?$/;
const EDGE = /^(---|\.\.\.)\s*$/;
/** What YAML would read as something other than a string, written plain. */
const NOT_A_STRING = /^(true|false|yes|no|on|off|null|~|[-+]?(\d|\.\d).*)$/i;

/** A scalar as it is written after `key: `. */
function scalar(v: PropertyScalar): string {
  if (typeof v !== "string") return String(v);
  return /^[A-Za-z][\w ./()+,-]*$/.test(v) && !/\s$/.test(v) && !NOT_A_STRING.test(v) ? v : JSON.stringify(v);
}

function entry(key: string, v: Exclude<PropertyValue, null>): string[] {
  if (!Array.isArray(v)) return [`${key}: ${scalar(v)}`];
  return v.length ? [`${key}:`, ...v.map((x) => `  - ${scalar(x)}`)] : [`${key}: []`];
}

/** Why `value` cannot be a property's value, or null when it can. */
export function propertyProblem(key: string, value: unknown): string | null {
  if (!PROPERTY_KEY.test(key) || key !== key.trim()) return `"${key}" is not a property name: letters, digits, spaces, "_", "." and "-", starting with a letter, digit or "_".`;
  const ok = (x: unknown) => typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x));
  if (value === null || ok(value) || (Array.isArray(value) && value.every(ok))) return null;
  return `"${key}" takes a string, a number, true or false, a list of those, or null to take it out.`;
}

export function setProperties(md: string, properties: Record<string, PropertyValue>): PropertiesSet {
  for (const [key, value] of Object.entries(properties)) {
    const problem = propertyProblem(key, value);
    if (problem) return { ok: false, message: problem };
  }
  const lines = md.split("\n");
  const close = EDGE.test((lines[0] ?? "").replace(/\r$/, "")) && lines[0]!.startsWith("---") ? lines.findIndex((l, i) => i > 0 && EDGE.test(l.replace(/\r$/, ""))) : -1;
  if (close < 0) {
    const added = Object.entries(properties).flatMap(([k, v]) => (v === null ? [] : entry(k, v)));
    if (!added.length) return { ok: true, markdown: md };
    const rest = md.replace(/^(\s*\n)+/, "");
    return { ok: true, markdown: `---\n${added.join("\n")}\n---\n${rest ? `\n${rest}` : ""}` };
  }

  let block = lines.slice(1, close);
  for (const [key, value] of Object.entries(properties)) {
    const at = block.findIndex((l) => KEY_LINE.exec(l)?.[1] === key);
    // Its value's lines: indented ones and list items, and blank lines between them.
    let last = at;
    for (let i = at + 1; at >= 0 && i < block.length; i++) {
      if (/^(\s|-(\s|$))/.test(block[i]!) && block[i]!.trim()) last = i;
      else if (block[i]!.trim()) break;
    }
    const written = value === null ? [] : entry(key, value);
    if (at >= 0) block = [...block.slice(0, at), ...written, ...block.slice(last + 1)];
    else block = [...block, ...written];
  }
  // A block left with nothing in it goes, with the blank line after it.
  if (!block.some((l) => l.trim())) return { ok: true, markdown: lines.slice(close + 1).join("\n").replace(/^(\s*\n)+/, "") };
  return { ok: true, markdown: [lines[0]!, ...block, ...lines.slice(close)].join("\n") };
}

/** A flow list's or a line's quoted text, unquoted as YAML would (double quotes as JSON, single by doubling). */
function unquoted(v: string): string | null {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      const s: unknown = JSON.parse(v);
      if (typeof s === "string") return s;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  return null;
}

/** One value as written after `key: ` or `- `: text, a number, true or false, or null, as `scalar` writes each. */
function valueOf(raw: string): PropertyScalar | null {
  const v = raw.replace(/\s+#.*$/, "").trim();
  const q = unquoted(v);
  if (q !== null) return q;
  if (!v || v === "~" || /^null$/i.test(v)) return null;
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === "true";
  if (/^[-+]?(\d+(\.\d+)?|\.\d+)$/.test(v)) return Number(v);
  return v;
}

/** `[a, "b, c", [[A link]]]`'s items, or null when the brackets are not one flow list. */
function flowItems(v: string): string[] | null {
  if (!v.startsWith("[") || !v.endsWith("]") || /^\[\[[^[\]]*\]\]$/.test(v)) return null;
  const inner = v.slice(1, -1);
  const items: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) quote = null;
    } else if ((c === '"' || c === "'") && !inner.slice(start, i).trim()) quote = c;
    else if (c === "[") depth++;
    else if (c === "]" && --depth < 0) return null;
    else if (c === "," && depth === 0) {
      items.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  if (depth !== 0 || quote) return null;
  items.push(inner.slice(start));
  return items.map((s) => s.trim()).filter((s, i, all) => s || all.length > 1);
}

/**
 * A doc's front matter as values (`read_page`'s `properties`): each top-level key with its text, number, true or false,
 * its list (`[a, b]`, or `- ` items on the lines below), or null when it has none. Read line by line and never
 * evaluated, as `setProperties` writes it, so what `set_properties` wrote reads back the same. Empty without a block.
 */
export function readProperties(md: string): Record<string, PropertyValue> {
  const lines = md.split("\n").map((l) => l.replace(/\r$/, ""));
  const close = lines[0]?.startsWith("---") && EDGE.test(lines[0]) ? lines.findIndex((l, i) => i > 0 && EDGE.test(l)) : -1;
  const out: Record<string, PropertyValue> = {};
  if (close < 0) return out;
  const block = lines.slice(1, close);
  for (let i = 0; i < block.length; i++) {
    const m = KEY_LINE.exec(block[i]!);
    if (!m || /^\s*#/.test(block[i]!)) continue;
    const key = m[1]!;
    const inline = (m[2] ?? "").trim();
    // What follows it: list items and indented lines, blank lines between them.
    const more: string[] = [];
    for (let j = i + 1; j < block.length && (/^(\s|-(\s|$))/.test(block[j]!) || !block[j]!.trim()); j++) {
      if (block[j]!.trim()) more.push(block[j]!);
      i = j;
    }
    if (/^[|>][-+]?$/.test(inline)) {
      out[key] = more.map((l) => l.trim()).join(inline.startsWith("|") ? "\n" : " ") || null;
      continue;
    }
    const flow = flowItems(inline);
    if (flow) out[key] = flow.map((s) => valueOf(s)).filter((x): x is PropertyScalar => x !== null);
    else if (inline) out[key] = valueOf(inline);
    else if (more.some((l) => /^\s*-(\s|$)/.test(l))) out[key] = more.map((l) => valueOf(l.trim().replace(/^-\s*/, ""))).filter((x): x is PropertyScalar => x !== null);
    else out[key] = more.length ? more.map((l) => l.trim()).join(" ") : null;
  }
  return out;
}

/** A value as the index and a filter compare it: text in lower case, a `[[link]]` by the page it names. */
function indexed(v: PropertyScalar): string {
  const s = String(v).trim();
  const link = /^\[\[([^[\]|]*)(?:\|[^[\]]*)?\]\]$/.exec(s);
  return (link ? link[1]! : s).trim().toLowerCase();
}

/** What a page's properties come to in the search index (`page_search.properties`, 0069): each key in lower case, with its values. */
export function propertyIndex(props: Record<string, PropertyValue>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(props)) {
    const values = (Array.isArray(value) ? value : value === null ? [] : [value]).map(indexed).filter(Boolean);
    if (!values.length) continue;
    const k = key.trim().toLowerCase();
    out[k] = [...new Set([...(out[k] ?? []), ...values])];
  }
  return out;
}

/** The most keys, and values per key, one filter names. */
export const MAX_FILTER_KEYS = 10;
export const MAX_FILTER_VALUES = 20;

/**
 * A `properties` filter (`search`, `list_pages`): each key to one value or a list of them, any of which matches; a page
 * matches when it has every key with one of its values (a list property: among its items), compared as the index
 * holds them. Answers it as the index compares it, or why it cannot be one.
 */
export function propertyFilter(arg: unknown): Record<string, string[]> | string {
  if (!arg || typeof arg !== "object" || Array.isArray(arg)) return 'properties is an object of property names to a value or a list of values, such as { "type": "company", "status": ["active", "prospect"] }.';
  const entries = Object.entries(arg as Record<string, unknown>);
  if (!entries.length) return "properties names at least one property.";
  if (entries.length > MAX_FILTER_KEYS) return `properties names at most ${MAX_FILTER_KEYS} properties.`;
  const ok = (x: unknown): x is PropertyScalar => typeof x === "string" || typeof x === "boolean" || (typeof x === "number" && Number.isFinite(x));
  const out: Record<string, string[]> = {};
  for (const [key, value] of entries) {
    if (!PROPERTY_KEY.test(key) || key !== key.trim()) return `"${key}" is not a property name: letters, digits, spaces, "_", "." and "-", starting with a letter, digit or "_".`;
    const values = Array.isArray(value) ? value : [value];
    if (!values.length || values.length > MAX_FILTER_VALUES || !values.every(ok)) return `"${key}" takes a value or a list of values (1 to ${MAX_FILTER_VALUES}), each text, a number, true or false.`;
    const v = values.map(indexed).filter(Boolean);
    if (!v.length) return `"${key}" takes a value that is not empty.`;
    out[key.toLowerCase()] = [...new Set(v)];
  }
  return out;
}
