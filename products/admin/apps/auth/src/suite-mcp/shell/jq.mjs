/**
 * The real jq (`jq-wasm`). just-bash's own evaluates a path it does not understand to something else and says
 * nothing: `del(.blocks[] | select(.id == "x"))` deletes nothing, so an edited file would be saved wrong as a
 * success.
 */
import { defineCommand } from "just-bash";
import { raw } from "jq-wasm/inline";
import { parseAllDocuments, stringify } from "yaml";
import { csvObjects, toCsv } from "./csv.mjs";

const text = (bytes) => Buffer.from(bytes, "latin1").toString("utf8");
const fail = (name, message, exitCode = 2) => ({ stdout: "", stderr: `${name}: ${message}\n`, exitCode });
class Usage extends Error {}

/** `-rc` is `-r -c`, `--arg name value` takes two more. */
function read(argv, takes) {
  const flags = [];
  const words = [];
  const rest = [...argv];
  while (rest.length) {
    const word = rest.shift();
    if (word === "--") {
      words.push(...rest.splice(0));
    } else if (word.startsWith("--") || (/^-[A-Za-z]$/.test(word))) {
      const [flag, inline] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word];
      const count = takes[flag];
      if (count === undefined) throw new Usage(`there is no ${flag} here. It takes: ${Object.keys(takes).join(" ")}`);
      const values = [...(inline === undefined ? [] : [inline]), ...rest.splice(0, count - (inline === undefined ? 0 : 1))];
      if (values.length < count) throw new Usage(`${flag} needs ${count === 1 ? "a value" : "a name and a value"}`);
      flags.push([flag, ...values]);
    } else if (/^-[A-Za-z]{2,}$/.test(word)) rest.unshift(...[...word.slice(1)].map((c) => `-${c}`));
    else words.push(word);
  }
  return { flags, words };
}

async function readFiles(ctx, files) {
  const texts = [];
  for (const file of files) texts.push(file === "-" ? text(ctx.stdin) : await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, file), "utf8"));
  return texts;
}

/** The real jq trims what it prints, so a string's own end is marked and the marks are taken off again. */
async function answer(name, input, query, flags, given, env) {
  const words = flags.has("-r") || flags.has("-j");
  let filter = `(${query}\n)`;
  const args = [...flags, ...given];
  if (/\benv\b|\$ENV\b/.test(query)) {
    filter = `(def env: $__env; $__env as $ENV | ${filter})`;
    args.push("--argjson", "__env", JSON.stringify(env));
  }
  if (words) filter += ' | if type == "string" then "\\u0002" + . + "\\u0003" else . end';
  const r = await raw(input, filter, args);
  const printed = words ? r.stdout.replace(/[\u0002\u0003]/g, "") : r.stdout;
  const stdout = r.stdout === "" ? "" : printed + (flags.has("-j") ? "" : "\n");
  return { stdout, stderr: r.stderr ? `${r.stderr.replace(/^jq: /, `${name}: `)}\n` : "", exitCode: r.exitCode };
}

const LONG = { "--raw-output": "-r", "--compact-output": "-c", "--compact": "-c", "--null-input": "-n", "--slurp": "-s", "--raw-input": "-R", "--sort-keys": "-S", "--exit-status": "-e", "--join-output": "-j", "--from-file": "-f", "--ascii-output": "-a", "--inplace": "-i", "--input-format": "-p", "--output-format": "-o" };
const short = (takes) => Object.assign(Object.fromEntries(Object.entries(LONG).flatMap(([long, s]) => (takes[s] === undefined ? [] : [[long, takes[s]]]))), takes);
const JQ = short({ "-r": 0, "-c": 0, "-n": 0, "-s": 0, "-R": 0, "-S": 0, "-e": 0, "-j": 0, "-a": 0, "-M": 0, "-C": 0, "-f": 1, "--tab": 0, "--stream": 0, "--indent": 1, "--arg": 2, "--argjson": 2, "--slurpfile": 2, "--rawfile": 2, "--help": 0, "-h": 0 });
const YQ = short({ "-r": 0, "-c": 0, "-n": 0, "-s": 0, "-S": 0, "-e": 0, "-j": 0, "-i": 0, "-p": 1, "-o": 1, "-P": 0, "--indent": 1, "--arg": 2, "--argjson": 2, "--help": 0, "-h": 0 });

async function given(ctx, flags) {
  const on = new Set();
  const values = [];
  for (const [flag, a, b] of flags) {
    if (flag === "--arg" || flag === "--argjson") values.push(flag, a, b);
    else if (flag === "--indent") values.push(flag, a);
    else if (flag === "--rawfile") values.push("--arg", a, (await readFiles(ctx, [b]))[0]);
    else if (flag === "--slurpfile") {
      const all = await raw((await readFiles(ctx, [b]))[0], ".", ["-s", "-c"]);
      if (all.exitCode) throw new Usage(`${b} is not JSON`);
      values.push("--argjson", a, all.stdout);
    } else if (!["-C", "-M", "-f", "-i", "-p", "-o", "-P"].includes(LONG[flag] ?? flag)) on.add(LONG[flag] ?? flag);
  }
  return { on, values };
}
const valueOf = (flags, name) => flags.find(([f]) => (LONG[f] ?? f) === name)?.[1];
const envOf = (ctx) => Object.fromEntries(ctx.env instanceof Map ? ctx.env : Object.entries(ctx.env ?? {}));
const guarded = (name, does) =>
  defineCommand(name, async (argv, ctx) => {
    if (ctx.origCommand && (argv.includes("--help") || argv.includes("-h"))) return ctx.origCommand(argv);
    try {
      return await does(argv, ctx);
    } catch (error) {
      return fail(name, error instanceof Error ? error.message : "failed");
    }
  });

export const jq = guarded("jq", async (argv, ctx) => {
  const { flags, words } = read(argv, JQ);
  const from = valueOf(flags, "-f");
  const query = from === undefined ? words.shift() ?? "." : (await readFiles(ctx, [from]))[0];
  const { on, values } = await given(ctx, flags);
  const input = words.length ? (await readFiles(ctx, words)).join("\n") : text(ctx.stdin);
  return answer("jq", input, query, on, values, envOf(ctx));
});

/** `csvjson people.csv | jq ...`: each cell its text. */
export const csvjson = guarded("csvjson", async (argv, ctx) => {
  if (argv.includes("--help") || argv.includes("-h")) return { stdout: "csvjson [-d <delimiter>] [file.csv]: the csv as a JSON list, a row an object, each cell its text\n", stderr: "", exitCode: 0 };
  const { flags, words } = read(argv, { "-d": 1, "--delimiter": 1, "-I": 0, "--no-inference": 0 });
  const delimiter = flags.find(([f]) => f === "-d" || f === "--delimiter")?.[1];
  const [source] = await readFiles(ctx, [words[0] ?? "-"]);
  return { stdout: `${JSON.stringify(csvObjects(source, delimiter === "\\t" ? "\t" : delimiter))}\n`, stderr: "", exitCode: 0 };
});
// just-bash's awk takes 0044 for 44, ignores -v OFS= and misses a key a script only names, each without a
// word.
export const awk = defineCommand("awk", async () =>
  fail("awk", "is not here: jq does it. Columns: jq -Rr 'split(\"\\t\") | .[1]'. A total: jq -Rn '[inputs | tonumber] | add'. A csv: csvjson file.csv | jq", 127),
);
export const xan = defineCommand("xan", async () => fail("xan", "is not here: csvjson file.csv | jq reads a csv with every cell as its text, and jq -r '... | @csv' or yq -p json -o csv writes one", 127));

const FORMATS = { yml: "yaml", y: "yaml", j: "json", tsv: "csv", x: "xml", c: "csv", t: "toml", i: "ini" };
const format = (word) => FORMATS[word] ?? word;

async function toJson(source, from, ctx) {
  if (from === "json") return source;
  if (from === "csv") return JSON.stringify(csvObjects(source));
  if (from !== "yaml") {
    const r = await ctx.exec(`yq -p ${from} -o json .`, { cwd: ctx.cwd, stdin: source, env: { [PLAIN]: "1" } });
    if (r.exitCode) throw new Usage(r.stderr.trim());
    return r.stdout;
  }
  const docs = parseAllDocuments(source, { version: "1.2", schema: "core" });
  const wrong = [...docs].flatMap((d) => d.errors)[0];
  if (wrong) throw new Usage(wrong.message);
  return [...docs].map((d) => JSON.stringify(d.toJS({ maxAliasCount: 0 }) ?? null)).join("\n");
}
const PLAIN = "__PLAIN_YQ";

export const yq = guarded("yq", async (argv, ctx) => {
  // Only its own reading of a toml, ini or xml file is just-bash's.
  if (envOf(ctx)[PLAIN]) return ctx.origCommand(argv);
  const { flags, words } = read(argv, YQ);
  // "yq e '.a' f" and "yq eval" are the same command.
  if (/^(e|eval)$/.test(words[0] ?? "") && words.length > 1) words.shift();
  // The other yq's way to read a variable of the shell.
  const query = (words.shift() ?? ".").replace(/\bstrenv\((\w+)\)/g, "env.$1");
  const { on, values } = await given(ctx, flags);
  const named = format(valueOf(flags, "-p") ?? "");
  const kind = (file) => named || (["json", "csv", "toml", "ini", "xml", "tsv"].includes(file.split(".").pop()) ? format(file.split(".").pop()) : "yaml");
  const inPlace = flags.some(([f]) => (LONG[f] ?? f) === "-i");
  if (inPlace && !words.length) throw new Usage("-i needs a file");
  if (query !== "." && !words.length && !ctx.stdin && !on.has("-n") && /^[\w./-]+\.ya?ml$/.test(query)) throw new Usage(`give a filter first: yq . ${query}`);
  const sources = words.length ? words : ["-"];
  let stdout = "";
  let last = { stderr: "", exitCode: 0 };
  for (const file of sources) {
    const from = kind(file);
    const to = format(valueOf(flags, "-o") ?? (inPlace ? from : on.has("-c") || on.has("-j") ? "json" : "yaml"));
    const input = on.has("-n") ? "null" : await toJson((await readFiles(ctx, [file]))[0], from, ctx);
    if (to === "json") last = await answer("yq", input, query, on, values, envOf(ctx));
    else {
      const as = new Set([...on].filter((f) => f !== "-r"));
      last = await answer("yq", input, query, as.add("-c"), values, envOf(ctx));
      if (last.exitCode === 0 || (on.has("-e") && last.stdout)) last.stdout = await fromJson(last.stdout, to, ctx);
    }
    if (last.exitCode && !on.has("-e")) return { ...last, stdout };
    if (!inPlace) stdout += last.stdout;
    else if (!last.stdout) return fail("yq", `${file}: the filter gave nothing, so the file is as it was`, 1);
    else await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, file), last.stdout);
  }
  return { ...last, stdout };
});

async function fromJson(lines, to, ctx) {
  const values = lines.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (to === "csv") return values.map(toCsv).join("");
  if (to !== "yaml") {
    const parts = [];
    for (const value of values) {
      const r = await ctx.exec(`yq -p json -o ${to} .`, { cwd: ctx.cwd, stdin: JSON.stringify(value), env: { [PLAIN]: "1" } });
      if (r.exitCode) throw new Usage(r.stderr.trim());
      parts.push(r.stdout);
    }
    return parts.join("");
  }
  // As `formatYamlFile` writes an app's file: what looks like a number or a date and is a word stays in quotes.
  const written = values.map((v) => (typeof v === "string" ? `${v}\n` : stringify(v, { version: "1.2", schema: "core", lineWidth: 0, aliasDuplicateObjects: false })));
  return written.length > 1 && values.some((v) => typeof v === "object" && v !== null) ? written.join("---\n") : written.join("");
}
