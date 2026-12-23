/**
 * just-bash reckons in JavaScript's numbers: past 2^53 and in `<<`, `&` and `|` it is wrong, and `${s[$k]:-0}`
 * inside `$(( ))` is always 0. `syntax.mjs` hands every `(( ))` and `$(( ))` to `__arith`, exact to 64 bits.
 */
import { defineCommand } from "just-bash";

/** This mark and the element's number stand for `name[sub]` in a text. */
export const ELEMENT = "\u0001";
const TOKENS = /\s*(?:(\d+#[\w@]+|0[xX][\da-fA-F]+|\d+)(?![\w.#])|([A-Za-z_]\w*|\u0001\d+)|(\*\*|(?:<<|>>|[&|^])\s*=(?!=)|\+\+|--|&&|\|\||[-+*/%]=|<<|>>|==|[<>!]\s*=(?!=)|[-+*/%<>=!~&|^?:,()]))/y;
const LEVELS = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", "<=", ">", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"], ["**"]];
const fit = (n) => BigInt.asIntN(64, n);
const fail = (why) => {
  throw new Error(why);
};

function number(text) {
  const [, base, digits] = /^(\d+)#([\w@]+)$/.exec(text) ?? [];
  if (!base) {
    if (/^0\d/.test(text)) return /[89]/.test(text) ? fail(`${text}: value too great for base (a number that starts with 0 is octal: write 10#${text})`) : fit(BigInt(`0o${text}`));
    return fit(BigInt(text));
  }
  const all = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ@_";
  if (base < 2 || base > 64) fail(`${text}: invalid arithmetic base`);
  return fit([...(base <= 36 ? digits.toLowerCase() : digits)].reduce((n, c) => {
    const d = all.indexOf(c);
    return d < Number(base) ? n * BigInt(base) + BigInt(d) : fail(`${text}: value too great for base`);
  }, 0n));
}
function apply(op, a, b) {
  if ((op === "/" || op === "%") && b === 0n) fail("division by 0");
  if (op === "**") {
    if (b < 0n) fail("exponent less than 0");
    let n = 1n;
    for (let base = a, e = b; e > 0n; e >>= 1n, base = fit(base * base)) if (e & 1n) n = fit(n * base);
    return n;
  }
  const does = {
    "+": () => a + b, "-": () => a - b, "*": () => a * b, "/": () => a / b, "%": () => a % b, "<<": () => a << (b & 63n), ">>": () => a >> (b & 63n), "&": () => a & b, "|": () => a | b, "^": () => a ^ b,
    "<": () => a < b, "<=": () => a <= b, ">": () => a > b, ">=": () => a >= b, "==": () => a === b, "!=": () => a !== b, ",": () => b,
  };
  return fit(BigInt(does[op]()));
}

export function evaluate(text, get, set, depth = 0) {
  if (depth > 50) fail("expression recursion level exceeded");
  const tokens = [];
  TOKENS.lastIndex = 0;
  for (let at = 0; text.slice(at).trim() !== ""; at = TOKENS.lastIndex) {
    const m = TOKENS.exec(text) ?? fail(`syntax error in arithmetic at "${text.slice(at).trim().slice(0, 30)}"`);
    tokens.push(m[1] !== undefined ? { n: m[1] } : m[2] !== undefined ? { name: m[2] } : m[3].replace(/\s/g, ""));
  }
  if (!tokens.length) return 0n;
  let at = 0;
  const is = (op) => tokens[at] === op && ++at > 0;
  const need = (op) => is(op) || fail(`syntax error in arithmetic: ${op} is missing`);
  const value = (name) => {
    const own = get(name) ?? "";
    return /^-?[1-9]\d{0,17}$|^0$/.test(own) ? BigInt(own) : evaluate(own, get, set, depth + 1);
  };
  // `live` is false in the half of && || and ?: that is not taken, which changes nothing and divides by nothing.
  const primary = (live) => {
    const t = tokens[at++];
    if (t === "(") {
      const n = comma(live);
      need(")");
      return n;
    }
    if (t === "++" || t === "--") {
      const { name } = tokens[at++] ?? {};
      if (!name) fail("syntax error in arithmetic: ++ needs a variable");
      const n = live ? apply(t[0], value(name), 1n) : 0n;
      if (live) set(name, n);
      return n;
    }
    if (t === "-") return fit(-primary(live));
    if (t === "+") return primary(live);
    if (t === "!") return primary(live) === 0n ? 1n : 0n;
    if (t === "~") return ~primary(live);
    if (t?.n !== undefined) return number(t.n);
    if (!t?.name) fail("syntax error in arithmetic: a number is missing");
    const now = live ? value(t.name) : 0n;
    for (const op of ["++", "--"]) if (is(op) && live) set(t.name, apply(op[0], now, 1n));
    return now;
  };
  const binary = (level, live) => {
    if (level === LEVELS.length) return primary(live);
    let left = binary(level + 1, live);
    for (let op = tokens[at]; typeof op === "string" && LEVELS[level].includes(op); op = tokens[at]) {
      at++;
      const taken = live && (op === "||" ? left === 0n : op === "&&" ? left !== 0n : true);
      const right = binary(op === "**" ? level : level + 1, taken);
      if (op === "||" || op === "&&") left = (op === "||" ? left !== 0n || right !== 0n : left !== 0n && right !== 0n) ? 1n : 0n;
      else left = live ? apply(op, left, right) : 0n;
    }
    return left;
  };
  const assign = (live) => {
    const { name } = tokens[at] ?? {};
    const op = tokens[at + 1];
    if (name && typeof op === "string" && /^(=|\*=|[-+/%&|^]=|<<=|>>=)$/.test(op)) {
      at += 2;
      const right = assign(live);
      if (!live) return 0n;
      const n = op === "=" ? right : apply(op.slice(0, -1), value(name), right);
      set(name, n);
      return n;
    }
    const test = binary(0, live);
    if (!is("?")) return test;
    const yes = comma(live && test !== 0n);
    need(":");
    const no = assign(live && test === 0n);
    return test !== 0n ? yes : no;
  };
  const comma = (live) => {
    let n = assign(live);
    while (is(",")) n = assign(live);
    return n;
  };
  const n = comma(true);
  return at < tokens.length ? fail("syntax error in arithmetic") : n;
}

/**
 * `__arith test "text"` is `((text))`, `print` is `$((text))` (which cannot change a variable, being a shell
 * of its own), `let` takes a text a word, and `set name sub "text"` is `name=$((text))`. After the text come
 * its elements: name, subscript, value.
 */
export const arith = (lost) =>
  defineCommand("__arith", async ([mode, ...args], ctx) => {
    const target = mode === "set" ? args.splice(0, 2) : null;
    const listed = mode === "let" ? [] : args.splice(1);
    const elements = Array.from({ length: listed.length / 3 }, (_, i) => listed.slice(i * 3, i * 3 + 3));
    const changed = new Map();
    const get = (name) => changed.get(name) ?? (name.startsWith(ELEMENT) ? elements[Number(name.slice(1))]?.[2] : ctx.env.get(name));
    const set = (name, n) => {
      if (mode === "print") fail("$(( )) changes no variable here: write ((x += 1)) on its own, or x=$((x + 1))");
      changed.set(name, String(n));
    };
    try {
      let n = 0n;
      for (const text of args) n = evaluate(text, get, set);
      for (const [name, value] of changed) {
        const [array, sub] = name.startsWith(ELEMENT) ? elements[Number(name.slice(1))] : [name];
        await ctx.assignShellVariable(array, value, sub);
      }
      if (target) await ctx.assignShellVariable(target[0], String(n), target[1] || undefined);
      return { stdout: mode === "print" ? `${n}\n` : "", stderr: "", exitCode: mode === "print" || target || n !== 0n ? 0 : 1 };
    } catch (error) {
      if (mode === "print" || target) lost.add(`$((${args[0]})) has no value: ${error.message}`);
      return { stdout: "", stderr: `bash: ${error.message}\n`, exitCode: 1 };
    }
  });
