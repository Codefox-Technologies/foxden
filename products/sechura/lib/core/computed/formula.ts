/**
 * The stored AST names fields by id, so relabelling touches nothing.
 * Blank propagates through arithmetic and comparisons (a comparison with blank is false, as in
 * conditions); `&` and CONCAT read blank as "".
 * No TODAY()/NOW(): a value must be a function of its inputs, or freshness would mean nothing.
 */

export type FType = "number" | "text" | "date" | "datetime" | "checkbox" | "blank";
export type BinOp = "+" | "-" | "*" | "/" | "&" | "=" | "!=" | "<" | "<=" | ">" | ">=";
export type Fn =
  | "IF" | "AND" | "OR" | "NOT" | "ROUND" | "ABS" | "MIN" | "MAX" | "CONCAT" | "LEN"
  | "UPPER" | "LOWER" | "DAYS" | "ISBLANK" | "BLANK";

export type FormulaNode =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "ref"; f: string }
  | { k: "neg"; a: FormulaNode }
  | { k: "bin"; op: BinOp; a: FormulaNode; b: FormulaNode }
  | { k: "call"; fn: Fn; args: FormulaNode[] };

export type FValue = number | string | boolean | null;

export class FormulaError extends Error {}

const MAX_LENGTH = 2_000;
const MAX_DEPTH = 40;

type Tok =
  | { t: "num"; v: number } | { t: "str"; v: string } | { t: "ref"; v: string } | { t: "id"; v: string }
  | { t: "op"; v: string } | { t: "(" } | { t: ")" } | { t: "," } | { t: "end" };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+(\.\d+)?|\.\d+)/.exec(src.slice(i));
      if (!m) throw new FormulaError(`Unexpected "${c}".`);
      out.push({ t: "num", v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      for (;;) {
        if (i >= src.length) throw new FormulaError("A text value is missing its closing quote.");
        const d = src[i]!;
        if (d === "\\" && i + 1 < src.length) { s += src[i + 1]; i += 2; continue; }
        if (d === '"') { i++; break; }
        s += d;
        i++;
      }
      out.push({ t: "str", v: s });
      continue;
    }
    if (c === "{") {
      const end = src.indexOf("}", i);
      if (end < 0) throw new FormulaError("A field reference is missing its closing }.");
      out.push({ t: "ref", v: src.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: "id", v: m[0] });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (["<=", ">=", "!=", "<>"].includes(two)) { out.push({ t: "op", v: two === "<>" ? "!=" : two }); i += 2; continue; }
    if ("+-*/&=<>".includes(c)) { out.push({ t: "op", v: c }); i++; continue; }
    if (c === "(") { out.push({ t: "(" }); i++; continue; }
    if (c === ")") { out.push({ t: ")" }); i++; continue; }
    if (c === ",") { out.push({ t: "," }); i++; continue; }
    throw new FormulaError(`Unexpected "${c}".`);
  }
  out.push({ t: "end" });
  return out;
}

const FNS: readonly Fn[] = ["IF", "AND", "OR", "NOT", "ROUND", "ABS", "MIN", "MAX", "CONCAT", "LEN", "UPPER", "LOWER", "DAYS", "ISBLANK", "BLANK"];

/** Undefined: unknown or unusable. */
export type RefResolver = (key: string) => { id: string; type: FType } | undefined;

export interface ParsedFormula { expr: FormulaNode; resultType: Exclude<FType, "blank">; refs: string[] }

export function parseFormula(src: unknown, resolve: RefResolver): ParsedFormula {
  if (typeof src !== "string" || !src.trim()) throw new FormulaError("A formula can't be empty.");
  if (src.length > MAX_LENGTH) throw new FormulaError(`A formula can be at most ${MAX_LENGTH} characters.`);
  const toks = lex(src);
  let p = 0;
  const refs = new Map<string, FType>();
  const peek = () => toks[p]!;
  const isOp = (...ops: string[]) => { const t = peek(); return t.t === "op" && ops.includes(t.v); };
  const expect = (t: Tok["t"]) => { if (peek().t !== t) throw new FormulaError(`Expected "${t}".`); p++; };

  const cmp = (d: number): FormulaNode => {
    let a = cat(d);
    while (isOp("=", "!=", "<", "<=", ">", ">=")) { const op = (toks[p++] as { v: BinOp }).v; a = { k: "bin", op, a, b: cat(d) }; }
    return a;
  };
  const cat = (d: number): FormulaNode => {
    let a = add(d);
    while (isOp("&")) { p++; a = { k: "bin", op: "&", a, b: add(d) }; }
    return a;
  };
  const add = (d: number): FormulaNode => {
    let a = mul(d);
    while (isOp("+", "-")) { const op = (toks[p++] as { v: BinOp }).v; a = { k: "bin", op, a, b: mul(d) }; }
    return a;
  };
  const mul = (d: number): FormulaNode => {
    let a = unary(d);
    while (isOp("*", "/")) { const op = (toks[p++] as { v: BinOp }).v; a = { k: "bin", op, a, b: unary(d) }; }
    return a;
  };
  const unary = (d: number): FormulaNode => {
    if (d > MAX_DEPTH) throw new FormulaError("That formula is nested too deeply.");
    if (isOp("-")) { p++; return { k: "neg", a: unary(d + 1) }; }
    if (isOp("+")) { p++; return unary(d + 1); }
    return atom(d + 1);
  };
  const atom = (d: number): FormulaNode => {
    const t = peek();
    p++;
    switch (t.t) {
      case "num": return { k: "num", v: t.v };
      case "str": return { k: "str", v: t.v };
      case "ref": {
        const r = resolve(t.v);
        if (!r) throw new FormulaError(`"${t.v}" isn't a field this formula can use.`);
        refs.set(r.id, r.type);
        return { k: "ref", f: r.id };
      }
      case "(": { const e = cmp(d); expect(")"); return e; }
      case "id": {
        const up = t.v.toUpperCase();
        if (up === "TRUE" || up === "FALSE") return { k: "bool", v: up === "TRUE" };
        if (!(FNS as readonly string[]).includes(up)) throw new FormulaError(`"${t.v}" isn't a function.`);
        expect("(");
        const args: FormulaNode[] = [];
        if (peek().t !== ")") {
          args.push(cmp(d));
          while (peek().t === ",") { p++; args.push(cmp(d)); }
        }
        expect(")");
        return { k: "call", fn: up as Fn, args };
      }
      default: throw new FormulaError("The formula is incomplete.");
    }
  };

  const expr = cmp(0);
  if (peek().t !== "end") throw new FormulaError("There's something extra at the end of the formula.");
  const t = typeOf(expr, (id) => refs.get(id) ?? "blank");
  if (t === "blank") throw new FormulaError("A formula must produce a value.");
  return { expr, resultType: t, refs: [...refs.keys()] };
}

const isTime = (t: FType) => t === "date" || t === "datetime";
const compatible = (a: FType, b: FType) => a === b || a === "blank" || b === "blank" || (isTime(a) && isTime(b));
const join = (a: FType, b: FType): FType => (a === "blank" ? b : b === "blank" ? a : a === b ? a : isTime(a) && isTime(b) ? "datetime" : "text");

export function typeOf(n: FormulaNode, refType: (id: string) => FType): FType {
  const T = (x: FormulaNode) => typeOf(x, refType);
  const check = (t: FType, ok: FType[]) => {
    if (t !== "blank" && !ok.includes(t)) throw new FormulaError(`Expected ${ok.join(" or ")} but got ${t}.`);
    return t;
  };
  const need = (x: FormulaNode, ...ok: FType[]) => check(T(x), ok);
  const arity = (fn: string, args: FormulaNode[], min: number, max = min) => {
    if (args.length < min || args.length > max) throw new FormulaError(`${fn} takes ${min === max ? min : `${min}–${max}`} value${max === 1 ? "" : "s"}.`);
  };
  switch (n.k) {
    case "num": return "number";
    case "str": return "text";
    case "bool": return "checkbox";
    case "ref": return refType(n.f);
    case "neg": need(n.a, "number"); return "number";
    case "bin": {
      // Each operand's type once: re-typing an operand at every level made a 40-term sum take hours.
      const a = T(n.a);
      const b = T(n.b);
      switch (n.op) {
        case "&": return "text";
        case "+": case "-":
          if (isTime(a) && (b === "number" || b === "blank")) return a;
          if (n.op === "-" && isTime(a) && isTime(b)) return "number";
          check(a, ["number"]); check(b, ["number"]); return "number";
        case "*": case "/": check(a, ["number"]); check(b, ["number"]); return "number";
        default:
          if (!compatible(a, b)) throw new FormulaError(`Can't compare ${a} with ${b}.`);
          if ((n.op !== "=" && n.op !== "!=") && (a === "checkbox" || b === "checkbox")) throw new FormulaError("Checkboxes can only be compared for equality.");
          return "checkbox";
      }
    }
    case "call": {
      const { fn, args } = n;
      switch (fn) {
        case "IF": {
          arity(fn, args, 2, 3);
          need(args[0]!, "checkbox");
          const a = T(args[1]!);
          const b = args[2] ? T(args[2]) : "blank";
          if (!compatible(a, b) && a !== "blank" && b !== "blank") return "text";
          return join(a, b);
        }
        case "AND": case "OR":
          if (!args.length) throw new FormulaError(`${fn} needs at least one value.`);
          for (const a of args) need(a, "checkbox");
          return "checkbox";
        case "NOT": arity(fn, args, 1); need(args[0]!, "checkbox"); return "checkbox";
        case "ROUND": arity(fn, args, 1, 2); for (const a of args) need(a, "number"); return "number";
        case "ABS": arity(fn, args, 1); need(args[0]!, "number"); return "number";
        case "MIN": case "MAX":
          if (!args.length) throw new FormulaError(`${fn} needs at least one value.`);
          for (const a of args) need(a, "number");
          return "number";
        case "CONCAT": for (const a of args) T(a); return "text";
        case "LEN": arity(fn, args, 1); need(args[0]!, "text"); return "number";
        case "UPPER": case "LOWER": arity(fn, args, 1); need(args[0]!, "text"); return "text";
        case "DAYS": arity(fn, args, 2); need(args[0]!, "date", "datetime"); need(args[1]!, "date", "datetime"); return "number";
        case "ISBLANK": arity(fn, args, 1); T(args[0]!); return "checkbox";
        case "BLANK": arity(fn, args, 0); return "blank";
      }
    }
  }
}

const DAY_MS = 86_400_000;
const ms = (v: string) => (v.length === 10 ? Date.parse(`${v}T00:00:00Z`) : Date.parse(v));
const isDateStr = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const TIME_RE = /^\d{4}-\d{2}-\d{2}(T|$)/;
/** Without the noise of binary fractions (0.1 + 0.2 is 0.3). */
export const tidy = (n: number): number => { const r = Math.round(n * 1e9) / 1e9; return Number.isFinite(r) ? r : n; };
const asText = (v: FValue): string => (v === null ? "" : typeof v === "boolean" ? (v ? "true" : "false") : String(typeof v === "number" ? tidy(v) : v));

/** Set, never thrown. */
export interface EvalIssue { message?: string }

/** The largest |ms| a JS Date holds (±100,000,000 days from 1970). */
const MAX_TIME_MS = 8.64e15;

/**
 * `get` returns a referenced field's value in formula form. Never throws on a value: a number or date out
 * of range gives blank and names the problem in `issue`.
 */
export function evaluate(n: FormulaNode, get: (id: string) => FValue, issue: EvalIssue = {}): FValue {
  const E = (x: FormulaNode) => evaluate(x, get, issue);
  const num = (v: number): number | null => {
    if (Number.isFinite(v)) return v;
    issue.message ??= "A number in this formula is out of range.";
    return null;
  };
  switch (n.k) {
    case "num": return n.v;
    case "str": return n.v;
    case "bool": return n.v;
    case "ref": return get(n.f);
    case "neg": { const a = E(n.a); return typeof a === "number" ? -a : null; }
    case "bin": {
      const a = E(n.a);
      const b = E(n.b);
      if (n.op === "&") return asText(a) + asText(b);
      if (a === null || b === null) return n.op === "=" || n.op === "!=" || ["<", "<=", ">", ">="].includes(n.op) ? false : null;
      switch (n.op) {
        case "+": case "-": {
          if (typeof a === "string" && typeof b === "number") {
            const t = ms(a) + (n.op === "+" ? b : -b) * DAY_MS;
            if (!Number.isFinite(t) || Math.abs(t) > MAX_TIME_MS) {
              issue.message ??= "A date in this formula is out of range.";
              return null;
            }
            return isDateStr(a) ? new Date(t).toISOString().slice(0, 10) : new Date(t).toISOString();
          }
          if (typeof a === "string" && typeof b === "string") return num((ms(a) - ms(b)) / DAY_MS);
          return num(n.op === "+" ? (a as number) + (b as number) : (a as number) - (b as number));
        }
        case "*": return num((a as number) * (b as number));
        case "/": return (b as number) === 0 ? null : num((a as number) / (b as number));
        default: {
          // As instants (a date is its UTC midnight).
          const times = typeof a === "string" && typeof b === "string" && TIME_RE.test(a) && TIME_RE.test(b);
          const x = times ? ms(a as string) : typeof a === "number" ? tidy(a) : a;
          const y = times ? ms(b as string) : typeof b === "number" ? tidy(b) : b;
          switch (n.op) {
            case "=": return x === y;
            case "!=": return x !== y;
            case "<": return (x as number) < (y as number);
            case "<=": return (x as number) <= (y as number);
            case ">": return (x as number) > (y as number);
            case ">=": return (x as number) >= (y as number);
          }
        }
      }
      return null;
    }
    case "call": {
      const { fn, args } = n;
      switch (fn) {
        case "IF": return E(args[0]!) === true ? E(args[1]!) : args[2] ? E(args[2]) : null;
        case "AND": return args.every((a) => E(a) === true);
        case "OR": return args.some((a) => E(a) === true);
        case "NOT": { const a = E(args[0]!); return a === null ? null : !a; }
        case "ROUND": {
          const a = E(args[0]!);
          const d = args[1] ? E(args[1]) : 0;
          if (typeof a !== "number" || typeof d !== "number") return null;
          const f = 10 ** Math.max(0, Math.min(10, Math.trunc(d)));
          // Half away from zero, like the money rollups. 15 digits: 1.005 * 100 is 100.49999999999999.
          const x = Math.abs(a) * f;
          const r = Math.round(x < 1e15 ? Number(x.toPrecision(15)) : x) / f;
          return num(a < 0 ? -r : r);
        }
        case "ABS": { const a = E(args[0]!); return typeof a === "number" ? num(Math.abs(a)) : null; }
        case "MIN": case "MAX": {
          const vs = args.map(E).filter((v): v is number => typeof v === "number");
          return vs.length ? (fn === "MIN" ? Math.min(...vs) : Math.max(...vs)) : null;
        }
        case "CONCAT": return args.map((a) => asText(E(a))).join("");
        case "LEN": { const a = E(args[0]!); return a === null ? null : String(a).length; }
        case "UPPER": { const a = E(args[0]!); return a === null ? null : String(a).toUpperCase(); }
        case "LOWER": { const a = E(args[0]!); return a === null ? null : String(a).toLowerCase(); }
        case "DAYS": {
          const a = E(args[0]!);
          const b = E(args[1]!);
          if (typeof a !== "string" || typeof b !== "string") return null;
          return num(Math.round(((ms(a) - ms(b)) / DAY_MS) * 1e6) / 1e6);
        }
        case "ISBLANK": { const a = E(args[0]!); return a === null || a === ""; }
        case "BLANK": return null;
      }
    }
  }
}
