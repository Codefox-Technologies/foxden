/**
 * By the tool's own input schema: `--stage won --limit 5 --open --ids a --ids b`, `--json '{"stage":"won"}'`,
 * or `--json -` for stdin. The product checks the values again; only what could be a slip of the command line
 * is refused here.
 */

interface Schema {
  type?: unknown;
  properties?: Record<string, Schema>;
  required?: unknown;
  description?: unknown;
  enum?: unknown;
  items?: Schema;
  anyOf?: unknown;
  oneOf?: unknown;
  default?: unknown;
  minimum?: unknown;
  maximum?: unknown;
}

export type ParsedArgs = { ok: true; args: Record<string, unknown>; stdinUnread: boolean } | { ok: false; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const schemaOf = (raw: unknown): Schema => (isObject(raw) ? (raw as Schema) : {});

/** Its alternatives' too. Empty: any. */
function typesOf(schema: Schema): Set<string> {
  const out = new Set<string>();
  for (const t of Array.isArray(schema.type) ? schema.type : [schema.type]) if (typeof t === "string") out.add(t);
  for (const v of Array.isArray(schema.enum) ? schema.enum : []) out.add(v === null ? "null" : typeof v);
  for (const alt of [schema.anyOf, schema.oneOf].flatMap((a) => (Array.isArray(a) ? a : []))) for (const t of typesOf(schemaOf(alt))) out.add(t);
  return out;
}

const itemsOf = (schema: Schema): Schema => {
  if (schema.items) return schemaOf(schema.items);
  for (const alt of [schema.anyOf, schema.oneOf].flatMap((a) => (Array.isArray(a) ? a : []))) if (schemaOf(alt).items) return schemaOf(schemaOf(alt).items);
  return {};
};

type Value = { ok: true; value: unknown } | { ok: false; message: string };
const took = (value: unknown): Value => ({ ok: true, value });

function valueFor(schema: Schema, raw: string): Value {
  const types = typesOf(schema);
  const any = types.size === 0;
  if (types.has("null") && raw === "null") return took(null);
  if (types.has("boolean") && (raw === "true" || raw === "false")) return took(raw === "true");
  // Where words are allowed too, `007` and a long number stay the words they are.
  const outside = (n: number) => (typeof schema.maximum === "number" && n > schema.maximum ? `at most ${schema.maximum}` : typeof schema.minimum === "number" && n < schema.minimum ? `at least ${schema.minimum}` : null);
  if ((types.has("number") || types.has("integer")) && /^-?\d+(\.\d+)?$/.test(raw) && (!types.has("string") || String(Number(raw)) === raw)) {
    const limit = outside(Number(raw));
    return limit ? { ok: false, message: `takes ${limit}` } : took(Number(raw));
  }
  if ((any || types.has("object") || types.has("array")) && /^\s*[[{]/.test(raw)) {
    try {
      return took(JSON.parse(raw));
    } catch {
      if (!any && !types.has("string")) return { ok: false, message: "is not JSON" };
    }
  }
  if (any || types.has("string")) return took(raw);
  return { ok: false, message: `takes ${[...types].join(" or ")}, not ${JSON.stringify(raw.slice(0, 40))}` };
}

/**
 * Not the writer's to think of: `confirm` is asked for with its value, and the shell makes a key
 * (`session.ts`).
 */
export const RETRY_KEY = "idempotency_key";
const SUPPLIED = new Set(["confirm", RETRY_KEY]);

const plain = (name: string) => name.replace(/[-_]/g, "").toLowerCase();

/** Those that share a word with it, or start as it does. */
function nearest(flag: string, known: Iterable<string>): string[] {
  const words = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[\s_-]+/).filter((w) => w.length > 1 && w !== "id");
  const asked = words(flag);
  return [...known].filter((name) => words(name).some((w) => asked.some((a) => a === w || (a.length > 2 && w.length > 2 && (w.startsWith(a.slice(0, 4)) || a.startsWith(w.slice(0, 4))))))).slice(0, 4);
}

/**
 * An app names a thing's own id `id` in one command and `dealId` in the next, so either is taken for the
 * other, and only for the thing the command's name (`tool`) says it is about.
 */
export function parseArgs(argv: readonly string[], stdin: string, inputSchema: unknown, tool = ""): ParsedArgs {
  const schema = schemaOf(inputSchema);
  const known = new Map(Object.entries(schema.properties ?? {}).map(([name, s]) => [name, schemaOf(s)]));
  const flags = [...known.keys()].map((n) => `--${n}`).join(", ") || "none";
  const nameOf = (flag: string): string | null => {
    if (known.has(flag)) return flag;
    const near = [...known.keys()].filter((n) => plain(n) === plain(flag));
    if (near.length === 1) return near[0]!;
    const about = (name: string) => /id$/.test(plain(name)) && plain(name).length > 3 && tool.split("_").some((w) => w === plain(name).slice(0, -2) || w === `${plain(name).slice(0, -2)}s`);
    if (plain(flag) !== "id") return known.has("id") && about(flag) ? "id" : null;
    const own = [...known.keys()].filter(about);
    return own.length === 1 ? own[0]! : null;
  };
  const required = (Array.isArray(schema.required) ? schema.required : []).filter((n): n is string => typeof n === "string" && !SUPPLIED.has(n));
  // A Map: a property called `__proto__` is a property like any other.
  const args = new Map<string, unknown>();
  const merge = (text: string): string | null => {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return "is not JSON";
    }
    if (!isObject(value)) return "is not a JSON object";
    for (const [k, v] of Object.entries(value)) args.set(k, v);
    return null;
  };

  let readStdin = false;
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    const flag = /^--([A-Za-z0-9_-]+)(?:=([\s\S]*))?$/.exec(word);
    if (!flag) return { ok: false, message: `${JSON.stringify(word.slice(0, 60))} is not a flag. Flags: ${flags}; or --json '{...}'.` };
    const inline = flag[2];
    const following = () => (inline !== undefined ? inline : argv[++i]);
    if (flag[1] === "json" && !known.has("json")) {
      const raw = following();
      if (raw === undefined) return { ok: false, message: "--json needs a JSON object, or - to read one from stdin." };
      readStdin ||= raw === "-";
      const wrong = merge(raw === "-" ? stdin : raw);
      if (wrong) return { ok: false, message: `${raw === "-" ? "stdin" : "--json"} ${wrong}.` };
      continue;
    }
    const name = nameOf(flag[1]!);
    if (!name) {
      const off = flag[1]!.startsWith("no-") ? nameOf(flag[1]!.slice(3)) : null;
      if (off && inline === undefined && typesOf(known.get(off)!).has("boolean")) {
        args.set(off, false);
        continue;
      }
      const near = nearest(flag[1]!.slice(0, 60), known.keys());
      return { ok: false, message: `there is no --${flag[1]!.slice(0, 60)}.${near.length ? ` Nearest: ${near.map((n) => `--${n}`).join(", ")}.` : ""} Flags: ${flags}; or --json '{...}'.` };
    }
    const at = known.get(name)!;
    const types = typesOf(at);
    if (types.has("boolean") && inline === undefined && !["true", "false", "null"].includes(argv[i + 1] ?? "")) {
      args.set(name, true);
      continue;
    }
    const raw = following();
    if (raw === undefined) return { ok: false, message: `--${name} needs a value.` };
    // A list takes its flag once for each item, or once with the whole list as JSON.
    const list = types.has("array") && !/^\s*\[/.test(raw) && raw !== "null";
    const value = valueFor(list ? itemsOf(at) : at, raw);
    if (!value.ok) return { ok: false, message: `--${name} ${value.message}.` };
    const before = args.get(name);
    if (list && Array.isArray(before)) before.push(value.value);
    else args.set(name, list ? [value.value] : value.value);
  }
  // Stdin is read only when `--json -` says so: inside `while read` it is the rest of the loop's lines.
  const missing = required.filter((n) => known.has(n) && !args.has(n));
  if (missing.length) {
    const lines = flagLines({ properties: Object.fromEntries(missing.map((n) => [n, known.get(n)])), required: missing });
    return { ok: false, message: `needs ${missing.map((n) => `--${n}`).join(", ")}. Nothing ran.\n${lines.join("\n")}${!readStdin && stdin.trim() ? "\n(stdin was not read: add --json - to take the arguments from it.)" : ""}` };
  }
  return { ok: true, args: Object.fromEntries(args), stdinUnread: !readStdin && stdin.trim() !== "" };
}

export function flagLines(inputSchema: unknown): string[] {
  const schema = schemaOf(inputSchema);
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(schema.properties ?? {}).map(([name, raw]) => {
    const s = schemaOf(raw);
    const types = [...typesOf(s)];
    const shape = Array.isArray(s.enum) ? s.enum.map(String).join("|") : types.includes("array") ? `${[...typesOf(itemsOf(s))].join("|") || "JSON"}, repeatable` : types.join("|") || "JSON";
    const keys = types.includes("object") && s.properties ? ` { ${Object.keys(s.properties).join(", ")} }` : "";
    const range = typeof s.maximum === "number" ? (typeof s.minimum === "number" ? ` ${s.minimum} to ${s.maximum}` : ` at most ${s.maximum}`) : typeof s.minimum === "number" && s.minimum > 1 ? ` at least ${s.minimum}` : "";
    const words = typeof s.description === "string" ? `  ${s.description.replace(/\s+/g, " ")}` : "";
    return `  --${name} <${shape}${range}>${keys}${required.has(name) ? " (required)" : ""}${words}`;
  });
}
