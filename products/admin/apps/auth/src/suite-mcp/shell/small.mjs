/** Where just-bash's own print something else than the real ones; and what is refused of the rest. */
import { defineCommand } from "just-bash";
import { relativeDate } from "./dates.mjs";
import { command, refuse, say, why } from "./words.mjs";

/** A half goes to the even one. */
const near = (n, d) => {
  const [q, r] = [n / d, (n % d) * 2n];
  return r > d || (r === d && q & 1n) ? q + 1n : q;
};
/** Held as the 64 bits the real printf holds, then rounded from exactly that. */
function fixed(text, places) {
  const [, sign, whole, part = "", power = "0"] = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text);
  let n = BigInt(whole + part || 0);
  let d = 1n;
  const shift = Number(power) - part.length;
  if (Math.abs(shift) > 5_000) refuse(`${text} is out of range`);
  if (shift < 0) d = 10n ** BigInt(-shift);
  else n *= 10n ** BigInt(shift);
  if (n > 0n) {
    let bits = 64 - (n.toString(2).length - d.toString(2).length);
    if (bits > 0 ? (n << BigInt(bits)) / d >= 1n << 64n : n / (d << BigInt(-bits)) >= 1n << 64n) bits--;
    n = near(bits > 0 ? n << BigInt(bits) : n, bits > 0 ? d : d << BigInt(-bits));
    d = bits > 0 ? 1n << BigInt(bits) : 1n;
    if (bits < 0) n <<= BigInt(-bits);
  }
  const all = near(n * 10n ** BigInt(places), d).toString().padStart(places + 1, "0");
  return (sign === "-" ? "-" : "") + (places ? `${all.slice(0, -places)}.${all.slice(-places)}` : all);
}
const powered = (text) => text.replace(/e([+-])(\d)$/, "e$10$2");
const FLOAT = /^[ \t]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/;
function number(kind, precision, text) {
  if (/[fFeEgG]/.test(kind)) {
    const read = FLOAT.exec(text)?.[1] ?? "0";
    const p = precision ?? 6;
    let out;
    if (text === "") return number(kind, precision, "0");
    if (/f/i.test(kind)) out = fixed(read, p);
    else if (/e/i.test(kind)) out = powered(Number(read).toExponential(p));
    else {
      const n = Number(read);
      const size = n === 0 ? 0 : Number(n.toExponential(Math.max(p, 1) - 1).split("e")[1]);
      out = size < -4 || size >= Math.max(p, 1) ? powered(n.toExponential(Math.max(p, 1) - 1).replace(/\.?0+e/, "e")) : n.toFixed(Math.max(p, 1) - 1 - size).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    }
    return { out: /[EG]/.test(kind) ? out.toUpperCase() : out, good: FLOAT.exec(text)?.[0].length === text.length };
  }
  if (text === "") return { out: "0", good: true };
  if (/^['"]/.test(text)) return { out: String([...text.slice(1)][0]?.codePointAt(0) ?? 0), good: true };
  const [all, sign, digits] = /^[ \t]*([+-]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*|)/.exec(text);
  const n = digits === "" ? 0n : /^0[0-7]/.test(digits) ? BigInt(`0o${digits.slice(1)}`) : BigInt(digits);
  const value = sign === "-" ? -n : n;
  const most = (1n << 63n) - 1n;
  const held = value > most ? most : value < -most - 1n ? -most - 1n : value;
  const plain = kind === "x" || kind === "X" ? 16 : kind === "o" ? 8 : 10;
  const out = (/[di]/.test(kind) ? held : BigInt.asUintN(64, held)).toString(plain);
  return { out: kind === "X" ? out.toUpperCase() : precision ? out.replace(/\d+/, (d) => d.padStart(precision, "0")) : out, good: digits !== "" && all.length === text.length };
}
/** The numbers of a format are put in as text, and just-bash prints the rest. */
export const printf = command("printf", async (argv, ctx) => {
  const own = argv[0] === "-v" ? argv.slice(0, 2) : [];
  const [format, ...args] = argv.slice(own.length + (argv[own.length] === "--" ? 1 : 0));
  const parts = format?.split(/(%[-+ #0']*(?:\*|\d+)?(?:\.(?:\*|\d*))?(?:\([^)]*\)T|[a-zA-Z%]))/) ?? [];
  if (!parts.some((p, i) => i % 2 && /[diuxXofFeEgG]$/.test(p))) return ctx.origCommand(argv);
  let stderr = "";
  let text = "";
  const words = [];
  do {
    const before = args.length;
    parts.forEach((p, i) => {
      if (i % 2 === 0 || p.endsWith("%")) return void (text += p);
      const [, flags, wide = "", , exact] = /^%([-+ #0']*)(\*|\d+)?(\.(\*|\d*))?/.exec(p);
      const star = (v) => (v === "*" ? args.shift() ?? "0" : v);
      const [width, precision] = [star(wide), star(exact)];
      const kind = p.at(-1);
      if (!/[diuxXofFeEgG]/.test(kind)) {
        text += `%${flags}${width}${precision === undefined ? "" : `.${precision}`}${/\(.*\)T$/.exec(p)?.[0] ?? kind}`;
        words.push(args.shift() ?? "");
        return;
      }
      if (flags.includes("#")) refuse(`the # of ${p} is not supported`);
      const given = args.shift();
      const { out, good } = number(kind, precision === undefined ? undefined : Number(precision || 0), given ?? "0");
      if (given !== undefined && !good) stderr += `printf: ${given}: invalid number\n`;
      let shown = out.startsWith("-") || /[uxXo]/.test(kind) ? out : (flags.includes("+") ? "+" : flags.includes(" ") ? " " : "") + out;
      const space = Number(width || 0) - shown.length;
      if (space > 0) shown = flags.includes("-") ? shown + " ".repeat(space) : flags.includes("0") ? shown.replace(/^[-+ ]?/, (s) => s + "0".repeat(space)) : " ".repeat(space) + shown;
      text += "%s";
      words.push(shown);
    });
    if (args.length === before) break;
  } while (args.length);
  const r = await ctx.origCommand([...own, "--", text, ...words]);
  return stderr ? { ...r, stderr: r.stderr + stderr, exitCode: 1 } : r;
});

export const seq = command("seq", async (argv) => {
  let [between, format, wide] = ["\n", null, false];
  const words = [...argv];
  while (/^-[a-z]/.test(words[0] ?? "")) {
    const flag = words.shift();
    if (flag === "-w") wide = true;
    else if (/^-[sf]/.test(flag)) {
      const value = flag.slice(2) || (words.shift() ?? refuse(`${flag} needs a value`));
      if (flag[1] === "s") between = value;
      else format = /^((?:[^%]|%%)*)%([-+ 0]*)(\d*)(?:\.(\d+))?([fgeE])((?:[^%]|%%)*)$/.exec(value) ?? refuse(`${value} is not a format: write -f '%03g'`);
    } else refuse(`there is no ${flag} here. It takes: -w -s -f`);
  }
  if (!words.length || words.length > 3) refuse("give a last number, a first and a last, or a first, a step and a last");
  for (const w of words) if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(w)) refuse(`invalid floating point argument: '${w}'`);
  const all = words.map((w) => (/e/i.test(w) ? String(Number(w)) : w.replace(/^\+/, "")));
  const [first, step, last] = all.length === 1 ? ["1", "1", all[0]] : all.length === 2 ? [all[0], "1", all[1]] : all;
  const decimals = (t) => t.split(".")[1]?.length ?? 0;
  const places = Math.max(decimals(first), decimals(step));
  const scale = Math.max(places, decimals(last));
  const whole = (t) => BigInt(t.replace(".", "") + "0".repeat(scale - decimals(t)));
  const [from, by, to] = [first, step, last].map(whole);
  if (by === 0n) refuse(`invalid Zero increment value: '${step}'`);
  const show = (n) => {
    const digits = String(n < 0n ? -n : n).padStart(scale + 1, "0");
    const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
    return (n < 0n ? "-" : "") + (places < scale ? text.slice(0, places - scale || undefined).replace(/\.$/, "") : text);
  };
  let texts = [];
  for (let n = from; by > 0n ? n <= to : n >= to; n += by) texts.push(show(n));
  if (format) {
    const [, before, flags, width, precision, kind, after] = format;
    texts = texts.map((t) => {
      const { out } = number(kind, precision === undefined ? undefined : Number(precision), t);
      const signed = flags.includes("+") && !out.startsWith("-") ? `+${out}` : out;
      const space = "0".repeat(Math.max(0, Number(width || 0) - signed.length));
      const filled = flags.includes("-") ? signed + space.replace(/0/g, " ") : flags.includes("0") ? signed.replace(/^[-+]?/, (s) => s + space) : space.replace(/0/g, " ") + signed;
      return (before + filled + after).replaceAll("%%", "%");
    });
  } else if (wide) {
    const written = (t) => t.replace(/^\./, "0.").replace(/^-\./, "-0.");
    const size = Math.max(...[first, last].map((t) => written(t).length - (decimals(t) ? decimals(t) + 1 : 0))) + (places ? places + 1 : 0);
    texts = texts.map((t) => t.replace(/^-?/, (s) => s + "0".repeat(Math.max(0, size - t.length))));
  }
  return say(texts.length ? `${texts.join(between)}\n` : "");
});

const DAY = /^(\d{4})-(\d\d?)-(\d\d?)(?=$|[T ])/;
export const date = command("date", async (argv, ctx) => {
  const args = argv.flatMap((a) => (a === "--utc" || a === "--universal" ? ["-u"] : /^-ud?$/.test(a) ? [...a.slice(1)].map((c) => `-${c}`) : /^-u?d./.test(a) ? [...(a[1] === "u" ? ["-u"] : []), "-d", a.replace(/^-u?d/, "")] : a.startsWith("--date=") ? ["-d", a.slice(7)] : [a]));
  let format = null;
  for (let i = args.length - 1; i >= 0; i--) {
    if (args[i - 1] === "-d" || args[i - 1] === "--date") continue;
    const iso = /^(?:-I|--iso-8601=?)(date|hours|minutes|seconds|)$/.exec(args[i]);
    if (iso) format = { "": "%F", date: "%F", hours: "%FT%H%:z", minutes: "%FT%H:%M%:z", seconds: "%FT%H:%M:%S%:z" }[iso[1]];
    else if (args[i].startsWith("+")) format = args[i].slice(1);
    else continue;
    args.splice(i, 1);
  }
  const at = args.findIndex((a) => a === "-d" || a === "--date");
  if (at >= 0) {
    const given = args[at + 1] ?? refuse("-d needs a date");
    const [, y, m, d] = DAY.exec(given) ?? [];
    if ((d && new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== Number(d)) || /^\d\d?-\d\d?-\d{4}/.test(given)) return say("", 1, `date: invalid date '${given}'\n`);
    const when = relativeDate(given);
    if (when) args.splice(at + 1, 1, when.toISOString());
  }
  if (format === null) return ctx.origCommand(args);
  // %-d, %^b, %q and %:z are made from what the plain ones print.
  const plain = async (f) => {
    const r = await ctx.origCommand([...args, `+${f}`]);
    if (r.exitCode) throw new Error(r.stderr.replace(/^date: /, "").trim());
    return r.stdout.replace(/\n$/, "");
  };
  let out = "";
  for (const [, flag, letter, text] of format.matchAll(/%([-_^0#:]|\d+)?([a-zA-Z%])|([^%]+|%)/g)) {
    if (text) out += text;
    else if (letter === "q") out += Math.ceil(Number(await plain("%m")) / 3);
    else if (letter === "n" || letter === "t" || letter === "%") out += { n: "\n", t: "\t", "%": "%" }[letter];
    else {
      const value = await plain(`%${letter}`);
      if (value === `%${letter}`) refuse(`%${letter} is not supported`);
      if (!flag) out += value;
      else if (flag === "-") out += value.replace(/^[0 ]+(?=\d)/, "");
      else if (flag === "_") out += value.replace(/^0+(?=\d)/, (z) => " ".repeat(z.length));
      else if (flag === "0") out += value.replace(/^ +/, (z) => "0".repeat(z.length));
      else if (flag === "^") out += value.toUpperCase();
      else if (flag === ":" && letter === "z") out += value.replace(/(\d\d)$/, ":$1");
      else if (letter === "N") out += value.slice(0, Number(flag));
      else refuse(`%${flag}${letter} is not supported`);
    }
  }
  return say(`${out}\n`);
});

const PATH = "\u0001";
/**
 * `-exec mv {} {}.bak \;`: just-bash fills in only a word that is `{}` and no more, so the words go through
 * here.
 */
export const each = defineCommand("__each", async ([path, name, ...args], ctx) => {
  const r = await ctx.exec(`'${name.replaceAll("'", "'\\''")}'`, { args: args.map((a) => a.replaceAll(PATH, path)), cwd: ctx.cwd, stdin: "", signal: ctx.signal });
  // One that fails does not fail the search.
  return { ...r, exitCode: 0 };
});
export const find = command("find", async (argv, ctx) => {
  const args = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-exec" || a === "-execdir" || a === "-ok") {
      if (a !== "-exec" || argv[i - 1] === "!" || argv[i - 1] === "-not") refuse(`${a} is taken only as the last word: find ... -exec grep -l x {} \\;`);
      const end = argv.findIndex((b, j) => j > i && (b === ";" || (b === "+" && argv[j - 1] === "{}")));
      if (end < 0) refuse("missing argument to -exec");
      const words = argv.slice(i + 1, end);
      if (argv.slice(end + 1).some((b) => b !== "-exec" && /^(-[a-z]+|!|\))$/.test(b)) && argv[end + 1] !== "-exec") refuse("what follows -exec ... would not wait for its answer here: list with -exec grep -l x {} \\; or loop over $(find ...)");
      args.push("-exec", ...(argv[end] === ";" ? ["__each", "{}", ...words.map((w) => w.replaceAll("{}", PATH))] : words), argv[end]);
      i = end;
    } else if (a === "-size") {
      const [, sign, n, unit] = /^([+-]?)(\d+)([cwbkMG]?)$/.exec(argv[++i] ?? "") ?? refuse("-size needs a size such as +10k");
      const size = { c: 1, w: 2, b: 512, "": 512, k: 1024, M: 1048576, G: 1073741824 }[unit];
      // A size counts in whole units, rounded up.
      if (sign !== "-") args.push("-size", `+${sign ? n * size : (n - 1) * size}c`);
      if (sign !== "+") args.push("-size", `-${sign ? (n - 1) * size + 1 : n * size + 1}c`);
      args.push("-type", "f");
      if (sign === "" && n === "0") args.splice(-6, 6, "-size", "-1c");
    } else {
      if (a === "-printf" && /%[^pfPshdm%]/.test(argv[i + 1] ?? "")) refuse("-printf takes %p %f %P %s %h %d %m");
      args.push(a);
    }
  }
  return ctx.origCommand(args);
});

export const stat = command("stat", async (argv, ctx) => {
  const i = argv.findIndex((a) => /^(-c|--format=|--printf=)/.test(a));
  if (i < 0) return ctx.origCommand(argv);
  const [, flag, inline] = /^(-c|--format=|--printf=)([^]*)$/.exec(argv[i]);
  const format = inline || argv[i + 1];
  const files = argv.filter((_, j) => j !== i && (inline || j !== i + 1));
  if (!files.length) refuse("missing operand");
  let stdout = "";
  let stderr = "";
  for (const file of files) {
    try {
      const s = await ctx.fs.stat(ctx.fs.resolvePath(ctx.cwd, file));
      const mode = s.mode & 0o777;
      const values = {
        "%": "%", n: file, s: s.size, F: s.isDirectory ? "directory" : s.size ? "regular file" : "regular empty file", a: mode.toString(8), Y: Math.floor(s.mtime.getTime() / 1000),
        y: `${s.mtime.toISOString().replace("T", " ").replace("Z", "000000")} +0000`, A: (s.isDirectory ? "d" : "-") + [6, 3, 0].flatMap((b) => [...("rwx")].map((c, k) => ((mode >> b) & (4 >> k) ? c : "-"))).join(""),
      };
      const text = format.replace(/%(.)/g, (_, c) => values[c] ?? refuse(`%${c} is not supported. It takes: %n %s %F %y %Y %a %A`));
      stdout += flag === "--printf=" ? text.replace(/\\([nt\\])/g, (_, c) => ({ n: "\n", t: "\t", "\\": "\\" })[c]) : `${text}\n`;
    } catch (error) {
      if (!error.code) throw error;
      stderr += `stat: cannot statx '${file}': ${why(error)}\n`;
    }
  }
  return say(stdout, stderr ? 1 : 0, stderr);
});

export const mktemp = command("mktemp", async (argv, ctx) => {
  if (argv.some((a) => a !== "-d")) refuse("takes only -d");
  const path = `/tmp/tmp.${Math.random().toString(36).slice(2, 12)}`;
  await (argv.length ? ctx.fs.mkdir(path) : ctx.fs.writeFile(path, ""));
  return say(`${path}\n`);
});

/** A word of the command line just-bash takes and gets wrong, and what to write instead. */
const WRONG = {
  join: [[(a) => a.filter((w) => /^-a/.test(w)).length > 1, "takes one -a"], [(a) => a.some((w) => /^-i/.test(w)), "has no -i"]],
  tr: [[(a) => a.some((w) => /\\\d/.test(w)), "takes no \\123: write the character"], [(a) => a.some((w) => /\[.\*\d*\]/.test(w)), "takes no [x*n]"], [(a) => a.some((w) => !/^-[a-zA-Z]+$/.test(w) && [...w.matchAll(/([^])-([^])/gu)].some(([, x, y]) => x > y)), "has a range that runs backwards: put the - last"]],
  diff: [[(a) => a.some((w) => /^(--unified=|-U)/.test(w)), "takes -u, without a number of lines"]],
  touch: [[(a) => a.some((w, i) => (a[i - 1] === "-d" && !DAY.test(w)) || /^(-d.|--date=(?!\d{4}-))/.test(w)), "takes a day as 2026-01-31"]],
  env: [[(a) => a.some((w, i) => !/^-|=/.test(w) && a[i - 1] !== "-u"), "does not run a command here: write A=1 command"]],
};
export const others = Object.entries(WRONG).map(([name, wrong]) =>
  command(name, async (argv, ctx) => {
    for (const [is, what] of wrong) if (is(argv)) refuse(what);
    return ctx.origCommand(argv);
  }),
);
