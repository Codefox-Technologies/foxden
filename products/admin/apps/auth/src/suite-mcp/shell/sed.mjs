/** As GNU's. A command not here is refused by name. */
import { matcher, translate } from "./posix.mjs";
import { bytes, command, count, decode, read, refuse, say, why } from "./words.mjs";

const TAKES = { n: 0, e: 1, f: 1, E: 0, r: 0, i: 0, s: 0, z: 0, u: 0 };
const LONG = { quiet: "n", silent: "n", expression: "e", file: "f", "regexp-extended": "E", "in-place": "i", separate: "s", "null-data": "z", unbuffered: "u" };
/** `\xEF\xBB\xBF`: bytes written out, as the characters they are. */
const written = (text, as) =>
  text.replace(/(?:\\x[0-9a-fA-F]{2})+/g, (run) => [...decode(Buffer.from(run.replaceAll("\\x", ""), "hex"), run)].map(as).join(""));
const NAMED = { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", a: "\x07" };

/** A block's `{` holds where its `}` is. */
function parse(source, extended) {
  let at = 0;
  const program = [];
  const blocks = [];
  const blank = (also = "") => {
    while (at < source.length && (/[ \t]/.test(source[at]) || also.includes(source[at]))) at++;
  };
  const number = () => {
    const found = /^\d+/.exec(source.slice(at, at + 20)) ?? refuse(`a number is missing at "${source.slice(at, at + 10)}"`);
    at += found[0].length;
    return Number(found[0]);
  };
  /** Its own `\end` read as the character. */
  const until = (end, keep) => {
    let out = "";
    for (; source[at] !== end; at++) {
      if (at >= source.length || source[at] === "\n") refuse(`a ${end} is missing`);
      if (source[at] === "\\" && at + 1 < source.length) {
        at++;
        if (source[at] !== end) out += `\\${source[at]}`;
        // "s|a\|b|x|": the delimiter as itself, which must not turn into an operator.
        else if (keep === "regex" && "(){}+?|.*^$[]".includes(end)) refuse(`write the script with another delimiter than ${end}`);
        else out += end === "&" && keep === "text" ? "\\&" : end;
      } else if (source[at] === "[" && keep === "regex" && end !== "[") {
        // The delimiter inside [ ] is a character like the others.
        const all = /^\[\^?\]?(?:\[:\w+:\]|[^\]\n])*\]/.exec(source.slice(at))?.[0] ?? "[";
        out += all;
        at += all.length - 1;
      } else out += source[at];
    }
    at++;
    return out;
  };
  const regex = (text, ignoreCase) => {
    if (text === "") return { empty: true };
    const t = translate(written(text, (c) => (/[\w\u0080-\u{10ffff}]/u.test(c) ? c : "^\\".includes(c) ? `\\${c}` : `[${c}]`)), "sed", extended);
    return { groups: t.groups, ...matcher(t, { ignoreCase }) };
  };
  const address = () => {
    if (/\d/.test(source[at] ?? "")) {
      const line = number();
      blank();
      if (source[at] !== "~") return { line };
      at++;
      return { first: line, step: number() };
    }
    if (source[at] === "$") return at++, { last: true };
    if (source[at] !== "/" && source[at] !== "\\") return null;
    if (source[at] === "\\") at++;
    const text = until(source[at++], "regex");
    let ignoreCase = false;
    for (; source[at] === "I" || source[at] === "M"; at++) source[at] === "I" ? (ignoreCase = true) : refuse("the M flag is not supported");
    return { regex: regex(text, ignoreCase) };
  };
  const replacement = (given) => {
    const text = written(given, (c) => ("&\\".includes(c) ? `\\${c}` : c));
    const parts = [];
    for (let i = 0; i < text.length; i++) {
      const next = text[i + 1];
      if (text[i] === "&") parts.push({ group: 0 });
      else if (text[i] !== "\\") parts.push(text[i]);
      else {
        i++;
        if (/\d/.test(next)) parts.push({ group: Number(next) });
        else if (/[ULulE]/.test(next)) parts.push({ letters: next });
        else if (/[cdox]/.test(next)) refuse(`\\${next} is not supported in a replacement`);
        else parts.push(NAMED[next] ?? next);
      }
    }
    return parts.reduce((all, part) => (typeof part === "string" && typeof all.at(-1) === "string" ? [...all.slice(0, -1), all.at(-1) + part] : [...all, part]), []);
  };
  /** "a text", or "a\" and the lines after it. */
  const text = () => {
    blank();
    if (source[at] === "\\") {
      at++;
      const line = /^[ \t]*\n/.exec(source.slice(at));
      if (line) at += line[0].length;
    }
    if (at >= source.length) refuse("expected \\ after a, c or i");
    let out = "";
    for (; at < source.length && source[at] !== "\n"; at++) {
      if (source[at] !== "\\") out += source[at];
      else if (++at < source.length) out += "nt".includes(source[at]) ? NAMED[source[at]] : source[at];
    }
    return `${out}\n`;
  };

  for (;;) {
    blank("\n;");
    if (at >= source.length) break;
    const one = { from: address(), to: null, not: false };
    if (one.from) {
      blank();
      if (source[at] === ",") {
        at++;
        blank();
        const more = source[at] === "+" || source[at] === "~" ? source[at++] : null;
        one.to = more ? { [more === "+" ? "plus" : "multiple"]: number() } : address() ?? refuse("a comma needs a second address");
      }
      if (one.from.line === 0 && !one.to?.regex) refuse("line 0 goes only with 0,/regex/");
    }
    blank();
    while (source[at] === "!") {
      one.not = true;
      at++;
      blank();
    }
    const name = (one.name = source[at++]);
    if (name === undefined) refuse("a command is missing");
    if (name === "#") {
      while (at < source.length && source[at] !== "\n") at++;
      continue;
    }
    if (name === "{") {
      blocks.push(one);
      program.push(one);
      continue;
    }
    if (name === "}") {
      const open = blocks.pop() ?? refuse("a } has no {");
      open.end = program.length;
    } else if (name === "s") {
      const delimiter = source[at++];
      const pattern = until(delimiter, "regex");
      const by = until(delimiter, "text");
      let ignoreCase = false;
      for (; /[gpiI0-9mMew]/.test(source[at] ?? ""); ) {
        if (/\d/.test(source[at])) one.nth = number() || refuse("the number of an s must not be 0");
        else if (/[mMew]/.test(source[at])) refuse(`the ${source[at]} flag of s is not supported`);
        else if (/i/i.test(source[at])) (ignoreCase = true), at++;
        else one[source[at++]] = true;
      }
      one.regex = regex(pattern, ignoreCase);
      one.by = replacement(by);
      const most = Math.max(0, ...one.by.map((p) => p.group ?? 0));
      if (!one.regex.empty && most > one.regex.groups) refuse(`\\${most} in the replacement names a group that is not there`);
    } else if (name === "y") {
      const delimiter = source[at++];
      const plain = (t) => [...t.replace(/\\([^])/g, (_, c) => NAMED[c] ?? c)];
      const [a, b] = [plain(until(delimiter, "regex")), plain(until(delimiter, "text"))];
      if (a.length !== b.length) refuse("y needs as many characters on both sides");
      one.map = new Map(a.map((c, i) => [c, b[i]]).reverse());
    } else if ("aic".includes(name)) {
      one.text = text();
      if (name !== "c" && one.to && name === "i") one.each = true;
    } else if (":btT".includes(name)) {
      blank();
      one.label = /^[^\n;}]*/.exec(source.slice(at))[0].trim();
      at += /^[^\n;}]*/.exec(source.slice(at))[0].length;
      if (name === ":" && !one.label) refuse(": needs a name");
    } else if (name === "r") {
      blank();
      one.file = /^[^\n]*/.exec(source.slice(at))[0];
      at += one.file.length;
      if (!one.file) refuse("r needs a file");
    } else if (name === "q" || name === "Q") {
      blank();
      one.code = /\d/.test(source[at] ?? "") ? number() : 0;
    } else if (!"dDpPnNgGhHx=z".includes(name)) refuse(`the command ${name} is not supported. It takes: s y d D p P n N g G h H x a i c r q Q = z b t T : { }`);
    blank();
    if (at < source.length && !"\n;}#".includes(source[at])) refuse(`unexpected ${source[at]} after the command ${name}`);
    if (name !== "}") program.push(one);
  }
  if (blocks.length) refuse("a { has no }");
  const labels = new Map(program.flatMap((c, i) => (c.name === ":" ? [[c.label, i]] : [])));
  for (const c of program) if ("btT".includes(c.name)) c.go = c.label ? labels.get(c.label) ?? refuse(`there is no label ${c.label}`) : program.length;
  return program;
}

/** With \U \L \u \l \E done. */
function fill(parts, groups) {
  let out = "";
  let all = "";
  let one = "";
  for (const part of parts) {
    if (part.letters) {
      if (/[UL]/.test(part.letters)) all = part.letters;
      else if (part.letters === "E") all = "";
      else one = part.letters;
      continue;
    }
    let text = typeof part === "string" ? part : groups[part.group] ?? "";
    if (text === "") continue;
    if (all) text = all === "U" ? text.toUpperCase() : text.toLowerCase();
    if (one) {
      const [first] = text;
      text = (one === "u" ? first.toUpperCase() : first.toLowerCase()) + text.slice(first.length);
      one = "";
    }
    out += text;
  }
  return out;
}

async function run(program, sources, { quiet, separator, fileText }) {
  const input = [];
  sources.forEach((text, i) => {
    const all = text.split(separator);
    const ended = all.at(-1) === "";
    if (ended) all.pop();
    all.forEach((line, j) => input.push([line, ended || j < all.length - 1 || i < sources.length - 1]));
  });
  const out = [];
  let missing = false;
  const print = (text, ended = true) => {
    if (missing) out.push(separator);
    out.push(text, ended ? separator : "");
    missing = !ended;
  };
  const raw = (text) => {
    if (text === "") return;
    if (missing) out.push(separator);
    missing = false;
    out.push(text);
  };
  let line = 0;
  let space = "";
  let ended = true;
  let hold = "";
  let later = [];
  let last = null; // the regex an empty one stands for
  const flush = async () => {
    for (const one of later) raw(one.file === undefined ? one.text : await fileText(one.file));
    later = [];
  };
  const next = async () => {
    [space, ended] = input[line++];
  };
  const using = (regex) => (last = regex.empty ? last ?? refuse("an empty regex before any other") : regex);
  const matches = (a) => (a.line !== undefined ? line === a.line : a.last ? line === input.length : a.step !== undefined ? (a.step ? line >= a.first && (line - a.first) % a.step === 0 : line === a.first) : using(a.regex).test(space));
  const chosen = (c) => {
    if (!c.from) return true;
    if (!c.to) return matches(c.from);
    if (c.until === undefined && c.from.line === 0) c.until = "open";
    if (c.until === undefined || c.until === null) {
      if (!matches(c.from)) return false;
      if (c.to.regex || c.to.last || c.to.step !== undefined) c.until = "open";
      else c.until = c.to.line ?? (c.to.plus !== undefined ? line + c.to.plus : c.to.multiple ? Math.ceil(line / c.to.multiple) * c.to.multiple : line);
      if (c.until !== "open" && c.until <= line) c.until = null;
      return true;
    }
    if (c.until === "open") {
      if (matches(c.to)) c.until = null;
      return true;
    }
    if (line > c.until) {
      c.until = null;
      return matches(c.from) ? ((c.until = c.to.plus !== undefined ? line + c.to.plus : null), true) : false;
    }
    if (line === c.until) c.until = null;
    return true;
  };
  let code = 0;
  let keep = false; // D starts again on what is left
  cycle: while (keep || line < input.length) {
    if (!keep) await next();
    keep = false;
    let replaced = false;
    let show = !quiet;
    let stop = false;
    for (let at = 0; at < program.length; at++) {
      const c = program[at];
      if (c.name !== ":" && chosen(c) === c.not) {
        if (c.name === "{") at = c.end - 1;
        continue;
      }
      if (c.name === "s") {
        const regex = using(c.regex);
        let text = "";
        let from = 0;
        let done = 0;
        for (let search = 0, seen = 0, before = -1; search <= space.length; ) {
          const m = regex.at(space, search);
          if (!m) break;
          // Nothing, right after a match, is not another match.
          if (m.end === m.index && m.index === before) {
            search = m.index + (space.codePointAt(m.index) > 0xffff ? 2 : 1);
            before = -1;
            continue;
          }
          seen++;
          before = m.end;
          if (seen >= (c.nth ?? 1)) {
            text += space.slice(from, m.index) + fill(c.by, m.groups);
            from = m.end;
            done++;
            if (!c.g) break;
          }
          search = m.end;
        }
        if (!done) continue;
        space = text + space.slice(from);
        replaced = true;
        if (c.p) print(space, ended);
      } else if (c.name === "y") space = [...space].map((x) => c.map.get(x) ?? x).join("");
      else if (c.name === "p") print(space, ended);
      else if (c.name === "P") space.includes("\n") ? print(space.split("\n", 1)[0]) : print(space, ended);
      else if (c.name === "=") raw(`${line}\n`);
      else if (c.name === "z") space = "";
      else if (c.name === "g") space = hold;
      else if (c.name === "G") space += `\n${hold}`;
      else if (c.name === "h") hold = space;
      else if (c.name === "H") hold += `\n${space}`;
      else if (c.name === "x") [space, hold] = [hold, space];
      else if (c.name === "i") raw(c.text);
      else if (c.name === "a" || c.name === "r") later.push(c);
      else if (c.name === "b" || (c.name === "t" && replaced) || (c.name === "T" && !replaced)) {
        replaced = c.name === "b" && replaced;
        at = c.go - 1;
      } else if (c.name === "t" || c.name === "T") replaced = false;
      else if (c.name === "c") {
        if (!c.to || c.not || c.until === null) raw(c.text);
        show = false;
        break;
      } else if (c.name === "d" || (c.name === "D" && !space.includes("\n"))) {
        show = false;
        break;
      } else if (c.name === "D") {
        space = space.slice(space.indexOf("\n") + 1);
        show = false;
        keep = true;
        break;
      } else if (c.name === "n" || c.name === "N") {
        if (line >= input.length) {
          // GNU prints what it holds when there is no next line.
          stop = true;
          break;
        }
        if (c.name === "n") {
          if (!quiet) print(space, ended);
          await flush();
          await next();
        } else {
          await flush();
          const held = space;
          await next();
          space = `${held}\n${space}`;
        }
      } else if (c.name === "q" || c.name === "Q") {
        code = c.code;
        stop = true;
        if (c.name === "Q") break cycle;
        break;
      }
    }
    if (show) print(space, ended);
    await flush();
    if (stop) break;
  }
  return { text: out.join(""), code };
}

export const sed = command("sed", async (argv, ctx) => {
  // "-i.bak" keeps a copy; its letters are not flags.
  let copy = null;
  const { words, flags, has } = read(argv, TAKES, LONG, {
    odd: (word, all) => {
      const kept = /^(?:-i|--in-place=)(.+)$/s.exec(word);
      if (kept) all.push(["i", true]), (copy = kept[1]);
      return kept !== null;
    },
  });
  const scripts = [];
  for (const [flag, value] of flags) if (flag === "e" || flag === "f") scripts.push(flag === "e" ? value : decode(await bytes(ctx, value), value).replace(/\n$/, ""));
  if (!scripts.length) scripts.push(words.shift() ?? refuse("give a script"));
  const source = scripts.join("\n");
  const options = {
    quiet: has("n") || /^#n(\n|$)/.test(source),
    separator: has("z") ? "\0" : "\n",
    fileText: (file) => bytes(ctx, file).then((b) => decode(b, file), () => ""),
  };
  const program = () => parse(source, has("E") || has("r"));
  if (has("i") && !words.length) refuse("no input files");
  const sources = [];
  let errors = "";
  program();
  for (const file of words.length ? words : ["-"]) {
    try {
      sources.push([file, await bytes(ctx, file)]);
    } catch (error) {
      errors += `sed: ${/EISDIR/.test(error.message) ? `couldn't edit ${file}: not a regular file` : `can't read ${file}: ${why(error)}`}\n`;
    }
  }
  const all = sources.map(([file, b]) => [file, decode(b, file)]);
  if (!has("i")) {
    const parts = has("s") ? all.map(([, text]) => [text]) : [all.map(([, text]) => text)];
    let stdout = "";
    for (const part of parts) {
      if (!all.length) break;
      const r = await run(program(), part.filter((text) => text !== ""), options);
      stdout += (stdout && !stdout.endsWith("\n") ? "\n" : "") + r.text;
      if (r.code) return say(stdout, r.code, errors);
    }
    return say(stdout, errors ? 2 : 0, errors);
  }
  for (const [file, text] of all) {
    const r = await run(program(), [text], options);
    const path = ctx.fs.resolvePath(ctx.cwd, file);
    try {
      if (copy) await ctx.fs.writeFile(copy.includes("*") ? refuse("-i takes an ending, not a pattern") : path + copy, text);
      if (r.text !== text) await ctx.fs.writeFile(path, r.text);
    } catch (error) {
      errors += `sed: ${file}: ${why(error)}\n`;
    }
    if (r.code) return say("", r.code, errors);
  }
  return say("", errors ? 4 : 0, errors);
});
