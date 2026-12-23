/**
 * POSIX patterns (basic, extended or Perl's) as JavaScript's, with Unicode's letters. What has no exact
 * translation is an error with what to write instead, never something near it.
 */
export class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why);
};

const WORD = "\\p{Alphabetic}\\p{N}_";
const SPACE = " \\t\\n\\v\\f\\r\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u2028\\u2029\\u205f\\u3000";
const CLASSES = {
  alpha: "\\p{Alphabetic}", digit: "0-9", alnum: "\\p{Alphabetic}\\p{N}", upper: "\\p{Uppercase}", lower: "\\p{Lowercase}", space: SPACE,
  blank: " \\t\\u1680\\u2000-\\u2006\\u2008-\\u200a\\u205f\\u3000", punct: "\\p{P}\\p{S}", xdigit: "0-9A-Fa-f", cntrl: "\\p{Cc}",
  graph: "\\p{L}\\p{M}\\p{N}\\p{P}\\p{S}", print: "\\p{L}\\p{M}\\p{N}\\p{P}\\p{S}\\p{Zs}",
};
const SHORT = {
  w: `[${WORD}]`, W: `[^${WORD}]`, s: `[${SPACE}]`, S: `[^${SPACE}]`,
  b: `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`, B: `(?:(?<=[${WORD}])(?=[${WORD}])|(?<![${WORD}])(?![${WORD}]))`,
  "<": `(?<![${WORD}])(?=[${WORD}])`, ">": `(?<=[${WORD}])(?![${WORD}])`, "`": "^", "'": "$",
};
const PERL_SHORT = { d: "[0-9]", D: "[^0-9]", h: "[ \\t]", A: "^", z: "$", Z: "$" };
const CONTROL = { n: "\\n", t: "\\t", r: "\\r", f: "\\f", v: "\\v" };
export const literal = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/-/g, "\\u002d");

/** `[...]` from just after its `[`: the JavaScript class, and where it ends. */
function bracket(chars, from, kind) {
  let at = from;
  const not = chars[at] === "^";
  if (not) at++;
  const items = []; // [text, its code point when it may start or end a range]
  for (let first = true; ; first = false) {
    const c = chars[at++];
    if (c === undefined) refuse("a [ has no ]");
    if (c === "]" && !first) break;
    const next = chars[at];
    if (c === "[" && next === ":") {
      const end = chars.indexOf(":", at + 1);
      const name = chars.slice(at + 1, end).join("");
      if (end < 0 || chars[end + 1] !== "]" || !CLASSES[name]) refuse(`there is no class [:${name}:]`);
      items.push([CLASSES[name]]);
      at = end + 2;
    } else if (c === "[" && (next === "." || next === "=")) refuse(`[${next} inside brackets is not supported`);
    else if (c === "\\" && kind === "perl") {
      at++;
      if (next === "x") {
        const hex = /^x(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{2}))/.exec(chars.slice(at - 1, at + 9).join("")) ?? refuse("a \\x needs two hex digits");
        at += hex[0].length - 1;
        items.push([`\\u{${hex[1] ?? hex[2]}}`, Number.parseInt(hex[1] ?? hex[2], 16)]);
      } else if (next === "p" || next === "P") {
        const end = chars[at] === "{" ? chars.indexOf("}", at) + 1 : at + 1;
        items.push([`\\${next}{${chars.slice(at, end).join("").replace(/[{}]/g, "")}}`]);
        at = end;
      } else if (CONTROL[next]) items.push([CONTROL[next], CONTROL[next].codePointAt(0)]);
      else if (/[wsdh]/.test(next)) items.push([(SHORT[next] ?? PERL_SHORT[next]).slice(1, -1)]);
      else if (/[a-zA-Z0-9]/.test(next)) refuse(`\\${next} inside brackets is not supported`);
      else items.push([literal(next), next.codePointAt(0)]);
    } else if (c === "\\" && kind === "sed" && CONTROL[next]) {
      items.push([CONTROL[next]]);
      at++;
    } else if (c === "\\" && next && /[wsdWSD]/.test(next)) refuse(`\\${next} inside brackets means a backslash and the letter: write ${/w/i.test(next) ? "[[:alnum:]_]" : /s/i.test(next) ? "[[:space:]]" : "[0-9]"}`);
    else items.push([literal(c), c.codePointAt(0), c]);
  }
  let out = "";
  for (let i = 0; i < items.length; i++) {
    const [text, low] = items[i];
    if (items[i + 1]?.[2] === "-" && i + 2 < items.length) {
      const [end, high] = items[i + 2];
      if (low !== undefined && high !== undefined) {
        if (low > high) refuse(`the range ${text}-${end} runs backwards`);
        out += `${text}-${end}`;
        i += 2;
        continue;
      }
      if (kind !== "perl") refuse("a range needs a character at each end");
    }
    out += text;
  }
  return [`[${not ? "^" : ""}${out}]`, at];
}

/**
 * `extended` as -E. `longest`: JavaScript's first match may be shorter than the one POSIX takes
 * (`foo|foobar`), so `matcher` looks on.
 */
export function translate(pattern, kind, extended) {
  const perl = kind === "perl";
  const ere = extended || perl;
  let flags = "u";
  const lead = perl ? /^\(\?([a-z]+)\)/.exec(pattern) : null;
  if (lead) {
    if (/[^ims]/.test(lead[1])) refuse(`(?${lead[1]}) is not supported`);
    flags += lead[1].replace(/m/g, "");
  }
  const chars = [...pattern.slice(lead?.[0].length ?? 0)];
  let out = "";
  let atom = null; // the last thing a quantifier would repeat, not yet in `out`
  let repeated = false;
  let groups = 0;
  let longest = false;
  let depth = 0;
  const open = []; // what `out` was before each group
  const put = (text) => {
    out += atom ?? "";
    atom = text;
    repeated = false;
  };
  const anchor = (text) => {
    put(null);
    out += text;
  };
  const fresh = () => atom === null && /(^|\||\((\?(:|=|!|<=|<!|<\w+>))?)$/.test(out.replace(/\\[^]/g, "x"));
  const quantify = (q) => {
    if (atom === null) refuse(`nothing for ${q} to repeat`);
    if (atom.endsWith(")") && atom.startsWith("(")) longest = true;
    // "a+?" repeats "a+" in POSIX; only Perl reads it as "as few as it can".
    atom = repeated ? `(?:${atom})${q}` : `${atom}${q}`;
    repeated = true;
  };
  for (let at = 0; at < chars.length; at++) {
    const c = chars[at];
    const next = chars[at + 1];
    const escaped = c === "\\";
    // Basic and extended swap what a backslash does to these.
    const special = escaped ? (!ere && next && "(){}+?|".includes(next) ? next : null) : ere && "(){}+?|".includes(c) ? c : null;
    if (escaped && next === undefined) refuse("it ends in a backslash");
    if (special === "(") {
      if (escaped) at++;
      put(null);
      const look = perl && chars[at + 1] === "?" ? /^\?(:|=|!|<=|<!|<[A-Za-z_]\w*>)/.exec(chars.slice(at + 1, at + 40).join("")) ?? refuse("this (?...) is not supported") : null;
      open.push(out);
      out = `(${look?.[0] ?? ""}`;
      at += look?.[0].length ?? 0;
      if (!look || /\w/.test(look[0])) groups++;
      depth++;
    } else if (special === ")") {
      if (!depth) {
        if (ere && !perl && !escaped) put("\\)");
        else refuse("a ) has no (");
        continue;
      }
      if (escaped) at++;
      put(null);
      const group = `${out})`;
      out = open.pop();
      depth--;
      atom = group;
    } else if (special === "|") {
      if (escaped) at++;
      put(null);
      out += "|";
      longest = true;
    } else if (special === "{") {
      const start = at + (escaped ? 2 : 1);
      const interval = /^(\d*)(,?)(\d*)/.exec(chars.slice(start, start + 14).join(""));
      const close = escaped ? "\\}" : "}";
      const end = start + interval[0].length;
      const valid = interval[0] !== "" && chars.slice(end, end + close.length).join("") === close && (!perl || interval[1] !== "");
      if (!valid || fresh()) {
        if (escaped) refuse("this \\{ is not a repeat");
        put("\\{");
        continue;
      }
      if (interval[3] && Number(interval[1] || 0) > Number(interval[3])) refuse("a repeat runs backwards");
      quantify(`{${interval[1] || 0}${interval[2]}${interval[3]}}`);
      at = end + close.length - 1;
      if (perl && chars[at + 1] === "?") atom += chars[++at];
    } else if (c === "*" || special === "+" || special === "?") {
      if (escaped) at++;
      if (!perl && fresh() && (c === "*" || !ere)) {
        put(literal(special ?? "*"));
        continue;
      }
      if (!ere && atom === null) {
        put(literal(special ?? "*"));
        continue;
      }
      if (perl && repeated) refuse(`${c} after a repeat is not supported`);
      quantify(special ?? "*");
      if (perl && chars[at + 1] === "?") atom += chars[++at];
    } else if (special === "}") {
      if (escaped) refuse("a \\} has no \\{");
      put("\\}");
    } else if (escaped) {
      at++;
      if (perl && next === "K") {
        if (depth || longest) refuse("\\K is taken only outside ( ) and |");
        anchor("(?<kept__>)");
        groups++;
      } else if (perl && next === "x") {
        const hex = /^(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{2}))/.exec(chars.slice(at + 1, at + 10).join("")) ?? refuse("a \\x needs two hex digits");
        put(`\\u{${hex[1] ?? hex[2]}}`);
        at += hex[0].length;
      } else if (perl && (next === "p" || next === "P")) {
        const end = chars[at + 1] === "{" ? chars.indexOf("}", at) : at + 1;
        put(`\\${next}{${chars.slice(at + 1, end + 1).join("").replace(/[{}]/g, "")}}`);
        at = end;
      } else if (/[1-9]/.test(next)) {
        if (Number(next) > groups) refuse(`\\${next} names a group that is not there`);
        put(`(?:\\${next})`);
      } else if (/[bB<>`']/.test(next) && !(perl && /[<>`']/.test(next))) anchor(SHORT[next]);
      else if (perl && /[AzZ]/.test(next)) anchor(PERL_SHORT[next]);
      else if (SHORT[next] && /[a-z]/i.test(next)) put(SHORT[next]);
      else if (perl && PERL_SHORT[next]) put(PERL_SHORT[next]);
      else if (kind !== "grep" && CONTROL[next]) put(CONTROL[next]);
      else if (next === "d") refuse("\\d is not a digit here: write [0-9]");
      else if (kind === "grep" && CONTROL[next]) refuse(`\\${next} is only the letter ${next} here: write $'\\${next}' or use -P`);
      else if (/[a-zA-Z0-9]/.test(next)) refuse(`\\${next} is not supported`);
      else put(next === "\n" ? "\\n" : literal(next));
    } else if (c === "[") {
      const [text, end] = bracket(chars, at + 1, kind);
      put(text);
      at = end - 1;
    } else if (c === "^" && (ere || fresh())) anchor("^");
    else if (c === "$" && (ere || next === undefined || (next === "\\" && (chars[at + 2] === ")" || chars[at + 2] === "|")))) anchor("$");
    else if (c === ".") put(perl && !flags.includes("s") ? "." : "[^]");
    else put(c === "\n" ? "\\n" : literal(c));
  }
  put(null);
  if (depth) refuse("a ( has no )");
  return { source: out, groups, flags, longest: longest && !perl };
}

/** A pattern ready to use: `test(text)`, and `at(text, from)`, its next match as `{ index, end, groups }` or null. */
export function matcher({ source, flags, longest }, { ignoreCase = false } = {}) {
  const all = flags + (ignoreCase && !flags.includes("i") ? "i" : "");
  const compile = (text, more) => {
    try {
      return new RegExp(text, all + more);
    } catch {
      return refuse("the pattern is not one this shell can read");
    }
  };
  const once = compile(source, "");
  const kept = source.includes("(?<kept__>)");
  const next = compile(source, kept ? "gd" : "g");
  const longer = new Map();
  return {
    test: (text) => once.test(text),
    at(text, from) {
      next.lastIndex = from;
      let m = next.exec(text);
      if (!m) return null;
      const { index } = m;
      while (longest && index + m[0].length < text.length) {
        // The same start, and fewer characters left after it than now.
        const left = text.length - index - m[0].length;
        if (!longer.has(left)) longer.set(left, compile(`(?:${source})(?![^]{${left},})`, "y"));
        const re = longer.get(left);
        re.lastIndex = index;
        const more = re.exec(text);
        if (!more) break;
        m = more;
      }
      return { index: kept ? m.indices.groups.kept__[0] : index, end: index + m[0].length, groups: m };
    },
  };
}
