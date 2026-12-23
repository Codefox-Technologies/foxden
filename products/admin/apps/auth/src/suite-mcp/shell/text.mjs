/**
 * As GNU's, in the C locale's order with Unicode's letters: just-bash's own give another answer and say
 * nothing (`-w` and `\+` in grep, the order of sort). A flag that is not here is refused, never passed over.
 */
import { defineCommand } from "just-bash";
import { literal, matcher, Refused, translate } from "./posix.mjs";
import { bytes, command, count, joined, lines, read, refuse, say, texts, why } from "./words.mjs";

const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const GLOB = (glob) => new RegExp(`^${[...glob].map((c) => (c === "*" ? "[^]*" : c === "?" ? "[^]" : literal(c))).join("")}$`, "u");

const GREP = { E: 0, F: 0, G: 0, P: 0, e: 1, f: 1, i: 0, y: 0, v: 0, w: 0, x: 0, c: 0, l: 0, L: 0, o: 0, n: 0, H: 0, h: 0, q: 0, s: 0, m: 1, A: 1, B: 1, C: 1, r: 0, R: 0, a: 0, "-include": 1, "-exclude": 1, "-exclude-dir": 1, "-color": 0, "-no-group-separator": 0 };
const GREP_LONG = {
  "extended-regexp": "E", "fixed-strings": "F", "basic-regexp": "G", "perl-regexp": "P", regexp: "e", file: "f", "ignore-case": "i", "invert-match": "v", "word-regexp": "w", "line-regexp": "x", count: "c",
  "files-with-matches": "l", "files-without-match": "L", "only-matching": "o", "line-number": "n", "with-filename": "H", "no-filename": "h", quiet: "q", silent: "q", "no-messages": "s", "max-count": "m",
  "after-context": "A", "before-context": "B", context: "C", recursive: "r", text: "a", include: "-include", exclude: "-exclude", "exclude-dir": "-exclude-dir", "no-group-separator": "-no-group-separator", "line-buffered": "a",
};

async function grepped(name, argv, ctx, kind) {
  const { words, flags, has, last, all } = read(argv.filter((a) => !/^--colou?r(=(auto|never))?$/.test(a)), GREP, GREP_LONG, {
    odd: (word, found) => /^-\d+$/.test(word) && found.push(["C", word.slice(1)]) > 0,
  });
  const given = [];
  for (const [flag, value] of flags) {
    if (flag === "e") given.push(...value.split("\n"));
    if (flag === "f") {
      const { found, errors } = await texts(name, ctx, [value]);
      if (errors) return say("", 2, errors);
      given.push(...lines(found[0].text));
    }
  }
  if (!has("e") && !has("f")) given.push(...(words.shift() ?? refuse("give a pattern")).split("\n"));
  const mode = [...flags].reverse().find(([f]) => "EFGP".includes(f))?.[0] ?? kind;
  if (mode === "P" && given.length > 1 && name !== "rg") refuse("-P takes one pattern");
  const parts = given.map((p) => (mode === "F" ? { source: literal(p), groups: 0, flags: "u" } : translate(p, mode === "P" ? "perl" : "grep", mode === "E")));
  if (parts.length > 1 && parts.some((p) => /\\[1-9]/.test(p.source))) refuse("\\1 is taken with one pattern only");
  let source = (mode === "F" ? parts.sort((a, b) => b.source.length - a.source.length) : parts).map((p) => (parts.length > 1 ? `(?:${p.source})` : p.source)).join("|");
  if (has("x")) source = `^(?:${source})$`;
  else if (has("w")) source = `(?<![\\p{Alphabetic}\\p{N}_])(?:${source})(?![\\p{Alphabetic}\\p{N}_])`;
  const ignoreCase = has("i") || has("y");
  const regex = parts.length ? matcher({ source, flags: parts[0].flags, longest: parts.length > 1 && mode !== "F" ? true : parts[0].longest }, { ignoreCase }) : null;
  // A long list of whole lines is looked up, not searched for.
  const whole = mode === "F" && has("x") && !ignoreCase ? new Set(given) : null;
  const chosen = (line) => (whole ? whole.has(line) : regex !== null && regex.test(line)) !== has("v");

  const walk = has("r") || has("R");
  const files = [];
  let errors = "";
  let bad = false;
  const only = all("-include").map(GLOB);
  const not = all("-exclude").map(GLOB);
  const notIn = all("-exclude-dir").map(GLOB);
  const look = async (path, top) => {
    const full = ctx.fs.resolvePath(ctx.cwd, path);
    if (!(await ctx.fs.stat(full)).isDirectory) {
      if (top || ((!only.length || only.some((g) => g.test(base(path)))) && !not.some((g) => g.test(base(path))))) files.push(path);
    } else for (const child of (await ctx.fs.readdir(full)).sort()) {
      if (!notIn.some((g) => g.test(child))) await look(path === "" ? child : `${path.replace(/\/$/, "")}/${child}`, false);
    }
  };
  for (const file of words.length ? words : [walk ? "" : "-"]) {
    if (!walk || file === "-") files.push(file);
    else await look(file, true).catch((error) => ((bad = true), (errors += `${name}: ${file}: ${why(error)}\n`)));
  }
  const named = has("h") ? false : has("H") || (walk && !(words.length === 1 && files[0] === words[0])) || words.length > 1;
  const most = has("m") ? count(last("m")) : Infinity;
  const context = (flag) => count([...flags].reverse().find(([f]) => f === flag || f === "C")?.[1] ?? "0");
  const [before, after] = [context("B"), context("A")];
  const out = [];
  let any = false;
  let printed = false;
  for (const file of files) {
    const { found, errors: failed } = await texts(name, ctx, [file]);
    if (failed) {
      bad = true;
      errors += failed;
      continue;
    }
    const label = file === "-" ? "(standard input)" : file;
    const all_ = lines(found[0].text);
    const hits = [];
    for (let i = 0; i < all_.length && hits.length < most; i++) if (chosen(all_[i])) hits.push(i);
    if (hits.length > 0 !== has("L")) any = true;
    if (has("q")) {
      if (any) return say("", 0, has("s") ? "" : errors);
      continue;
    }
    if (has("l") || has("L")) {
      if (hits.length > 0 !== has("L")) out.push(label);
      continue;
    }
    if (has("c")) {
      out.push(`${named ? `${label}:` : ""}${hits.length}`);
      continue;
    }
    const lead = (i, mark) => `${named ? label + mark : ""}${has("n") ? i + 1 + mark : ""}`;
    if (has("o")) {
      if (has("v")) continue;
      for (const i of hits) {
        for (let from = 0; ; ) {
          const m = regex.at(all_[i], from);
          if (!m) break;
          if (m.end > m.index) out.push(lead(i, ":") + all_[i].slice(m.index, m.end));
          from = m.end > m.index ? m.end : m.end + (all_[i].codePointAt(m.end) > 0xffff ? 2 : 1);
          if (from > all_[i].length) break;
        }
      }
      continue;
    }
    if (!before && !after) {
      for (const i of hits) out.push(lead(i, ":") + all_[i]);
      continue;
    }
    let shown = -1;
    hits.forEach((i, n) => {
      const from = Math.max(shown + 1, i - before);
      if (printed && (from > shown + 1 || shown < 0) && !has("-no-group-separator")) out.push("--");
      for (let j = from; j < i; j++) out.push(lead(j, "-") + all_[j]);
      out.push(lead(i, ":") + all_[i]);
      printed = true;
      const to = Math.min(i + after, (hits[n + 1] ?? all_.length) - 1);
      for (let j = i + 1; j <= to; j++) out.push(lead(j, "-") + all_[j]);
      shown = Math.max(i, to);
    });
  }
  return say(joined(out), bad ? 2 : any ? 0 : 1, has("s") ? "" : errors);
}
const RG = { "--no-heading": null, "--no-line-number": null, "-N": null, "--no-filename": "-h", "-I": "-h", "-g": "--include", "--glob": "--include" };
export const greps = [
  command("grep", (argv, ctx) => grepped("grep", argv, ctx, "G")),
  command("egrep", (argv, ctx) => grepped("egrep", argv, ctx, "E")),
  command("fgrep", (argv, ctx) => grepped("fgrep", argv, ctx, "F")),
  // rg's patterns are near enough to -P, and it looks through folders by itself.
  command("rg", async (argv, ctx) => {
    if (argv.some((a) => /^-[a-zA-Z]*r|^--(replace|type|multiline)|^-[tTUu.]/.test(a))) refuse("takes only what grep takes, and -g and -N");
    const words = argv.flatMap((a) => (a in RG ? RG[a] ?? [] : [a]));
    const plain = words.filter((a, i) => !a.startsWith("-") && !/^(-[efmABC]|--include)$/.test(words[i - 1] ?? ""));
    const here = plain.length < (words.some((a) => /^-[ef]/.test(a)) ? 1 : 2) && !ctx.stdinProvided;
    const r = await grepped("rg", ["-P", "-r", ...words, ...(here ? ["."] : [])].map((a, i, l) => (l.includes("-F") && a === "-P" ? "-F" : a)), ctx, "P");
    return { ...r, stdout: words.includes("-c") ? joined(lines(r.stdout).filter((l) => !/(^|:)0$/.test(l))) : r.stdout };
  }),
];

const surrogate = /[\ud800-\udfff]/;
/** The order of the bytes; JavaScript's own is another only past U+FFFF. */
const byBytes = (a, b) => (a === b ? 0 : surrogate.test(a) || surrogate.test(b) ? Buffer.compare(Buffer.from(a), Buffer.from(b)) : a < b ? -1 : 1);

/** Its sign, its whole part without leading zeros and its decimals. */
function numeric(text) {
  const [, sign, whole, part = ""] = /^[ \t\n]*(-?)(\d*)(?:\.(\d*))?/.exec(text);
  const near = Number(`${sign}${whole || 0}.${part || 0}`);
  return { near, exact: whole.length + part.length > 15 ? [whole.replace(/^0+/, ""), part.replace(/0+$/, "")] : null, negative: sign === "-" };
}
function byNumber(a, b) {
  if (a.near !== b.near || !a.exact || !b.exact) return a.near - b.near;
  const c = a.exact[0].length - b.exact[0].length || byBytes(a.exact[0], b.exact[0]) || byBytes(a.exact[1], b.exact[1]);
  return a.negative ? -c : c;
}
const UNITS = "KMGTPEZY";
const human = (text) => {
  const unit = /^[ \t\n]*-?\d*(?:\.\d*)?([a-zA-Z]?)/.exec(text)[1];
  const n = numeric(text);
  const rank = n.near === 0 ? 0 : (UNITS.indexOf(unit === "k" ? "K" : unit) + 1 || 0) * Math.sign(n.near);
  return { rank: unit === "" ? 0 : rank, n };
};
/**
 * GNU's `filevercmp`: digits as numbers, `~` before all, letters before other marks, an ending like `.tar.gz`
 * last.
 */
function byVersion(a, b) {
  if (a === b) return 0;
  const cut = (s) => s.replace(/(?:\.[A-Za-z~][A-Za-z0-9~]*)*$/, "");
  const order = (c) => (c === undefined ? -1 : /\d/.test(c) ? 0 : /[A-Za-z]/.test(c) ? c.charCodeAt(0) : c === "~" ? -2 : c.charCodeAt(0) + 256);
  const compare = (x, y) => {
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      while ((i < x.length && !/\d/.test(x[i])) || (j < y.length && !/\d/.test(y[j]))) {
        const c = order(x[i]) - order(y[j]);
        if (c) return c;
        i++;
        j++;
      }
      const [m, n] = [/^0*(\d*)/.exec(x.slice(i)), /^0*(\d*)/.exec(y.slice(j))];
      const c = m[1].length - n[1].length || byBytes(m[1], n[1]);
      if (c) return c;
      i += m[0].length;
      j += n[0].length;
    }
    return 0;
  };
  for (const s of ["", ".", ".."]) if (a === s || b === s) return a === s ? -1 : 1;
  if ((a[0] === ".") !== (b[0] === ".")) return a[0] === "." ? -1 : 1;
  return compare(cut(a), cut(b)) || compare(a, b);
}

const isBlank = (c) => c === " " || c === "\t";
const KINDS = "nghVfbr";
function key(text) {
  const m = /^(\d+)(?:\.(\d+))?([a-zA-Z]*)(?:,(\d+)(?:\.(\d+))?([a-zA-Z]*))?$/.exec(text) ?? refuse(`-k ${text} is not a key: write -k2,2n`);
  const options = m[3] + (m[6] ?? "");
  for (const o of options) if (!KINDS.includes(o)) refuse(`the key option ${o} is not supported. It takes: ${[...KINDS].join(" ")}`);
  if (m[1] === "0" || m[4] === "0" || m[2] === "0") refuse("fields and characters are numbered from 1");
  return { field: m[1] - 1, char: (m[2] ?? 1) - 1, skipStart: m[3].includes("b"), endField: m[4] ? Number(m[4]) : null, endChar: Number(m[5] ?? 0), skipEnd: (m[6] ?? "").includes("b"), options };
}
/** Blanks before a field are the field's own when no `-t` is given. */
function part(line, k, tab) {
  const past = (fields, whole) => {
    let at = 0;
    for (let n = 0; n < fields && at < line.length; n++) {
      if (tab !== null) {
        const next = line.indexOf(tab, at);
        if (next < 0) return line.length;
        at = next + (n < fields - 1 || !whole ? tab.length : 0);
      } else {
        while (at < line.length && isBlank(line[at])) at++;
        while (at < line.length && !isBlank(line[at])) at++;
      }
    }
    return at;
  };
  const skip = (at) => {
    while (at < line.length && isBlank(line[at])) at++;
    return at;
  };
  let from = past(k.field, false);
  if (k.skipStart) from = skip(from);
  from = Math.min(line.length, from + k.char);
  if (k.endField === null) return line.slice(from);
  let to;
  if (k.endChar === 0) to = past(k.endField, true);
  else {
    to = past(k.endField - 1, false);
    if (k.skipEnd) to = skip(to);
    to = Math.min(line.length, to + k.endChar);
  }
  return line.slice(from, Math.max(from, to));
}
const SORTS = {
  n: [numeric, byNumber],
  h: [human, (a, b) => a.rank - b.rank || byNumber(a.n, b.n)],
  g: [(t) => /^[ \t]*[+-]?(?:0x[\da-f]+|\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|inf(?:inity)?)/i.exec(t)?.[0].trim() ?? null, (a, b) => (a === null || b === null ? (a === null ? 0 : 1) - (b === null ? 0 : 1) : general(a) - general(b) || 0)],
  V: [(t) => t, byVersion],
};
const general = (t) => Number(t.replace(/^\+/, "").replace(/^(-?)inf(inity)?$/i, "$1Infinity"));

export const sort = command("sort", async (argv, ctx) => {
  const { words, has, last, all } = read(argv, { n: 0, g: 0, h: 0, V: 0, r: 0, f: 0, b: 0, u: 0, s: 0, c: 0, C: 0, k: 1, t: 1, o: 1 }, {
    "numeric-sort": "n", "general-numeric-sort": "g", "human-numeric-sort": "h", "version-sort": "V", reverse: "r", "ignore-case": "f", "ignore-leading-blanks": "b", unique: "u", stable: "s", check: "c", key: "k", "field-separator": "t", output: "o",
  });
  const tab = has("t") ? (last("t") === "\\0" ? "\0" : last("t")) : null;
  if (tab !== null && [...tab].length !== 1) refuse(`-t takes one character, not ${tab}${tab === "\\t" ? ": write -t $'\\t'" : ""}`);
  const options = [...KINDS].filter(has).join("");
  const whole = { field: 0, char: 0, skipStart: false, endField: null, options: "" };
  const keys = (has("k") ? all("k").map(key) : [whole]).map((k) => {
    // A key without options of its own takes the command's.
    const own = k.options.replace(/b/g, "") || k.skipStart || k.skipEnd ? k.options : options;
    const by = [..."nghV"].filter((o) => own.includes(o));
    if (by.length > 1) refuse(`-${by.join(" and -")} do not go together`);
    if (own === options && options.includes("b")) k.skipStart = k.skipEnd = true;
    const [make, compare] = SORTS[by[0]] ?? [own.includes("f") ? (t) => t.toUpperCase() : (t) => t, byBytes];
    return { make: (line) => make(k.field || k.char || k.endField !== null || k.skipStart ? part(line, k, tab) : line), compare, turn: own.includes("r") ? -1 : 1 };
  });
  const { found, errors } = await texts("sort", ctx, words);
  if (errors) return say("", 2, errors);
  const rows = found.flatMap(({ text }) => lines(text)).map((line) => ({ line, keys: keys.map((k) => k.make(line)) }));
  const byKeys = (a, b) => {
    for (let i = 0; i < keys.length; i++) {
      const c = keys[i].compare(a.keys[i], b.keys[i]);
      if (c) return c * keys[i].turn;
    }
    return 0;
  };
  const compare = has("s") || has("u") ? byKeys : (a, b) => byKeys(a, b) || byBytes(a.line, b.line) * (has("r") ? -1 : 1);
  if (has("c") || has("C")) {
    const at = rows.findIndex((row, i) => i > 0 && (has("u") ? compare(rows[i - 1], row) >= 0 : compare(rows[i - 1], row) > 0));
    return at < 0 ? say("") : say("", 1, has("C") ? "" : `sort: ${found[0].file}:${at + 1}: disorder: ${rows[at].line}\n`);
  }
  rows.sort(compare);
  const kept = has("u") ? rows.filter((row, i) => i === 0 || byKeys(rows[i - 1], row) !== 0) : rows;
  const text = joined(kept.map((row) => row.line));
  if (!has("o")) return say(text);
  await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, last("o")), text);
  return say("");
});

const ESCAPES = { t: "\t", n: "\n", "\\": "\\", 0: "" };
export const cut = command("cut", async (argv, ctx) => {
  const { words, has, last } = read(argv, { f: 1, d: 1, c: 1, s: 0, "-complement": 0, "-output-delimiter": 1 }, { fields: "f", delimiter: "d", characters: "c", "only-delimited": "s", complement: "-complement", "output-delimiter": "-output-delimiter" });
  if (has("f") === has("c")) refuse("give a list of fields (-f) or of characters (-c)");
  const ranges = last("f", last("c")).split(/[, ]/).map((r) => {
    const m = /^(\d*)(-?)(\d*)$/.exec(r);
    if (!m || r === "" || r === "-" || m[1] === "0" || m[3] === "0") refuse(`${r} is not a field: they are numbered from 1`);
    const [from, to] = [Number(m[1] || 1), m[2] ? Number(m[3] || Infinity) : Number(m[1])];
    return from > to ? refuse(`the range ${r} runs backwards`) : [from, to];
  });
  const wanted = (n) => ranges.some(([from, to]) => n >= from && n <= to) !== has("-complement");
  const tab = last("d", "\t");
  if (has("d") && (has("c") || [...tab].length !== 1)) refuse(`-d takes one character and goes with -f${tab === "\\t" ? ": a tab is the default" : ""}`);
  const between = last("-output-delimiter", has("c") ? "" : tab);
  if (has("c") && between) refuse("--output-delimiter goes with -f");
  const { found, errors } = await texts("cut", ctx, words);
  const out = [];
  for (const { text } of found) {
    for (const line of lines(text)) {
      if (has("f") && !line.includes(tab)) {
        if (!has("s")) out.push(line);
        continue;
      }
      out.push((has("c") ? [...line] : line.split(tab)).filter((_, i) => wanted(i + 1)).join(between));
    }
  }
  return say(joined(out), errors ? 1 : 0, errors);
});

export const paste = command("paste", async (argv, ctx) => {
  const { words, has, last } = read(argv, { d: 1, s: 0 }, { delimiters: "d", serial: "s" });
  const marks = [...last("d", "\t").matchAll(/\\([^])|([^\\])/gu)].map(([, e, c]) => c ?? ESCAPES[e] ?? refuse(`\\${e} is not a delimiter`));
  if (!marks.length) marks.push("");
  const files = words.length ? words : ["-"];
  const { found, errors } = await texts("paste", ctx, [...new Set(files)]);
  if (errors) return say("", 1, errors);
  const all = new Map(found.map(({ file, text }) => [file, lines(text)]));
  const glue = (cells) => cells.map((cell, i) => (i ? marks[(i - 1) % marks.length] : "") + cell).join("");
  if (has("s")) return say(joined(files.map((file) => glue(all.get(file).splice(0)))));
  // A file named twice, as in "paste - -", gives its lines in turn.
  const turn = new Map();
  const columns = files.map((file) => {
    const n = turn.get(file) ?? 0;
    turn.set(file, n + 1);
    return { file, n };
  });
  const step = (file) => (file === "-" ? turn.get(file) : 1);
  const rows = Math.max(0, ...columns.map(({ file }) => Math.ceil(all.get(file).length / step(file))));
  const out = [];
  for (let i = 0; i < rows; i++) out.push(glue(columns.map(({ file, n }) => all.get(file)[file === "-" ? i * step(file) + n : i] ?? "")));
  return say(joined(out));
});

const SIZES = { "": 1, b: 512, K: 1024, k: 1024, KiB: 1024, kB: 1000, KB: 1000, M: 1048576, MiB: 1048576, MB: 1e6, G: 1073741824 };
/** Bytes in, bytes out, so a file that is no text comes through as it is. */
const ends = (name) =>
  command(name, async (argv, ctx) => {
    const { words, has, flags } = read(argv, { n: 1, c: 1, q: 0, v: 0 }, { lines: "n", bytes: "c", quiet: "q", silent: "q", verbose: "v" }, {
      odd: (word, all) => {
        const plain = /^-(\d+)$/.exec(word) ?? (name === "tail" ? /^(\+\d+)$/.exec(word) : null);
        return plain !== null && all.push(["n", plain[1]]) > 0;
      },
    });
    const [unit, amount] = [...flags].reverse().find(([f]) => f === "n" || f === "c") ?? ["n", "10"];
    const [, sign, digits, size] = /^([+-]?)(\d+)([a-zA-Z]*)$/.exec(amount) ?? refuse(`${amount} is not a number of ${unit === "n" ? "lines" : "bytes"}`);
    const n = Number(digits) * (SIZES[size] ?? refuse(`${size} is not a size`));
    // All but the last n, or the first n; for tail what is left out.
    const cutAt = (all, starts) => {
      const total = starts.length;
      const at = name === "head" ? (sign === "-" ? total - n : n) : sign === "+" ? n - 1 : total - n;
      return at <= 0 ? 0 : at >= total ? all.length : starts[at];
    };
    let errors = "";
    const out = [];
    for (const file of words.length ? words : ["-"]) {
      let all;
      try {
        all = await bytes(ctx, file);
      } catch (error) {
        errors += /EISDIR/.test(error.message) ? `${name}: error reading '${file}': Is a directory\n` : `${name}: cannot open '${file}' for reading: ${why(error)}\n`;
        continue;
      }
      if (has("v") || (words.length > 1 && !has("q"))) out.push(Buffer.from(`${out.length ? "\n" : ""}==> ${file === "-" ? "standard input" : file} <==\n`));
      let at;
      if (unit === "c") at = Math.max(0, Math.min(all.length, name === "head" ? (sign === "-" ? all.length - n : n) : sign === "+" ? n - 1 : all.length - n));
      else {
        const starts = all.length ? [0] : [];
        for (let i = all.indexOf(10); i >= 0 && i + 1 < all.length; i = all.indexOf(10, i + 1)) starts.push(i + 1);
        at = cutAt(all, starts);
      }
      out.push(name === "head" ? all.subarray(0, at) : all.subarray(at));
    }
    return { ...say(Buffer.concat(out).toString("latin1"), errors ? 1 : 0, errors), stdoutKind: "bytes" };
  });
export const head = ends("head");
export const tail = ends("tail");
export const tac = command("tac", async (argv, ctx) => {
  const { found, errors } = await texts("tac", ctx, read(argv, {}).words);
  // Each line keeps its own end, so a last one without a newline runs into the line before it.
  return say(found.map(({ text }) => (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).reverse().join("")).join(""), errors ? 1 : 0, errors);
});

export const uniq = command("uniq", async (argv, ctx) => {
  const { words, has, last } = read(argv, { c: 0, d: 0, u: 0, D: 0, i: 0, f: 1, s: 1, w: 1 }, { count: "c", repeated: "d", unique: "u", "ignore-case": "i", "skip-fields": "f", "skip-chars": "s", "check-chars": "w" });
  if (words.length > 1) refuse(`takes one file: write uniq ${words[0]} > ${words[1]}`);
  if (has("D") && has("c")) refuse("-D and -c do not go together");
  const [fields, chars, width] = ["f", "s", "w"].map((f) => (has(f) ? count(last(f)) : null));
  const seen = (line) => {
    let text = fields ? line.replace(new RegExp(`^(?:[ \\t]*[^ \\t]*){${fields}}`), "") : line;
    if (chars || width !== null) text = [...text].slice(chars ?? 0, width === null ? undefined : (chars ?? 0) + width).join("");
    return has("i") ? text.toLowerCase() : text;
  };
  const { found, errors } = await texts("uniq", ctx, words);
  if (errors) return say("", 1, errors);
  const groups = [];
  let last_ = null;
  for (const line of lines(found[0].text)) {
    const now = seen(line);
    if (groups.length && now === last_) groups.at(-1).push(line);
    else groups.push([line]);
    last_ = now;
  }
  const kept = groups.filter((g) => (!has("u") || g.length === 1) && (!(has("d") || has("D")) || g.length > 1));
  return say(joined(has("D") ? kept.flat() : kept.map((g) => (has("c") ? `${String(g.length).padStart(7)} ${g[0]}` : g[0]))));
});

/** Blanks apart, quotes and backslashes taken off. */
function split(text) {
  const words = [];
  for (const line of lines(text)) {
    let word = null;
    const row = [];
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === " " || c === "\t") {
        if (word !== null) row.push(word);
        word = null;
      } else if (c === "'" || c === '"') {
        const end = line.indexOf(c, i + 1);
        if (end < 0) refuse(`unmatched ${c === "'" ? "single" : "double"} quote; by default quotes are special to xargs unless you use the -0 option`);
        word = (word ?? "") + line.slice(i + 1, end);
        i = end;
      } else if (c === "\\" && i + 1 < line.length) word = (word ?? "") + line[++i];
      else word = (word ?? "") + c;
    }
    if (word !== null) row.push(word);
    if (row.length) words.push(row);
  }
  return words;
}
export const comm = command("comm", async (argv, ctx) => {
  const { found, errors } = await texts("comm", ctx, argv.filter((a) => !/^-./.test(a)));
  if (errors) return say("", 1, errors);
  for (const { file, text } of found) if (lines(text).some((line, i, all) => i > 0 && byBytes(all[i - 1], line) > 0)) refuse(`${file} is not in sorted order: sort it first`);
  return ctx.origCommand(argv);
});

const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;
export const xargs = defineCommand("xargs", async (argv, ctx) => {
  try {
    const { words, has, last } = read(argv, { n: 1, I: 1, L: 1, d: 1, 0: 0, r: 0, t: 0, P: 1 }, { null: "0", delimiter: "d", "max-args": "n", "max-lines": "L", "no-run-if-empty": "r", replace: "I", "max-procs": "P", verbose: "t" }, { stop: true });
    const { found } = await texts("xargs", ctx, []);
    const { text } = found[0];
    const mark = last("I");
    const by = has("0") ? "\0" : has("d") ? { "\\n": "\n", "\\t": "\t", "\\0": "\0" }[last("d")] ?? last("d") : null;
    if (by !== null && by.length !== 1) refuse(`-d takes one character, not ${by}`);
    let rows;
    if (by !== null) rows = (text.endsWith(by) ? text.slice(0, -1) : text).split(by).filter((_, i, l) => l.length > 1 || text !== "").map((w) => [w]);
    // With -I a line is one word: its blanks stay, those before it go.
    else if (mark !== undefined) rows = lines(text).map((l) => l.replace(/^[ \t]+/, "")).filter(Boolean).map((l) => [split(l.replace(/[ \t]/g, (c) => `\\${c}`))[0]?.[0] ?? ""]);
    else rows = split(text);
    const [name = "echo", ...rest] = words;
    const size = has("n") ? count(last("n")) || refuse("-n takes 1 or more") : Infinity;
    const runs = [];
    if (mark !== undefined) for (const [word] of rows) runs.push(rest.map((a) => a.replaceAll(mark, word)));
    else if (has("L")) {
      const rowsEach = count(last("L")) || refuse("-L takes 1 or more");
      for (let i = 0; i < rows.length; i += rowsEach) runs.push([...rest, ...rows.slice(i, i + rowsEach).flat()]);
    } else {
      const all = rows.flat();
      for (let i = 0; i < all.length; i += size) runs.push([...rest, ...all.slice(i, i + size)]);
      if (!all.length && !has("r")) runs.push(rest);
    }
    let stdout = "";
    let stderr = "";
    let exitCode = 0;
    for (const args of runs) {
      if (has("t")) stderr += `${[name, ...args].join(" ")}\n`;
      const r = await ctx.exec(quoted(name), { args, cwd: ctx.cwd, stdin: "", signal: ctx.signal });
      stdout += r.stdout;
      stderr += r.stderr;
      if (r.exitCode === 255) return say(stdout, 124, `${stderr}xargs: ${name}: exited with status 255; aborting\n`);
      if (r.exitCode === 126 || r.exitCode === 127) return say(stdout, r.exitCode, stderr);
      if (r.exitCode) exitCode = 123;
    }
    return say(stdout, exitCode, stderr);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return say("", /unmatched/.test(error.message) ? 1 : 2, `xargs: ${error.message}\n`);
  }
});
