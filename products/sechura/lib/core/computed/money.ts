import type { FormulaNode } from "./formula";

/**
 * Whether a formula's answer is money, and in which currency:
 * {price} * {qty}: money
 * {budget} - {spent}: money, in the same currency
 * IF(x, {amount}, 0): money, a bare number takes the money's side
 * {spent} / {budget}: a plain number, a ratio
 * {gbp} + {usd} and {amount} + {qty}: plain numbers
 * Only a display choice on the field: the value stays a plain number in major units, so filters and sorts
 * don't change meaning.
 */
export type Money =
  | { k: "money"; code: string }
  | { k: "scalar" } // a number from a field that isn't money (a count, hours)
  | { k: "any" }    // a written number or a blank: takes whatever it meets
  | { k: "mixed" }  // money that doesn't add up to one currency
  | { k: "none" };  // not a number at all (text, a date, a checkbox)

const SCALAR: Money = { k: "scalar" };
const ANY: Money = { k: "any" };
const MIXED: Money = { k: "mixed" };
const NONE: Money = { k: "none" };

/** They must agree. */
function same(a: Money, b: Money): Money {
  if (a.k === "none" || b.k === "none") return NONE;
  if (a.k === "mixed" || b.k === "mixed") return MIXED;
  if (a.k === "any") return b;
  if (b.k === "any") return a;
  if (a.k === "money" && b.k === "money") return a.code === b.code ? a : MIXED;
  if (a.k === "money" || b.k === "money") return MIXED;
  return SCALAR;
}

function times(a: Money, b: Money): Money {
  if (a.k === "none" || b.k === "none") return NONE;
  if (a.k === "mixed" || b.k === "mixed") return MIXED;
  if (a.k === "money" && b.k === "money") return MIXED;
  if (a.k === "money") return a;
  if (b.k === "money") return b;
  return a.k === "any" && b.k === "any" ? ANY : SCALAR;
}

function over(a: Money, b: Money): Money {
  if (a.k === "none" || b.k === "none") return NONE;
  if (a.k === "mixed" || b.k === "mixed") return MIXED;
  if (a.k === "money" && b.k === "money") return SCALAR; // a ratio, whatever the currencies
  if (b.k === "money") return MIXED;                    // a number per pound isn't money
  if (a.k === "money") return a;
  return a.k === "any" && b.k === "any" ? ANY : SCALAR;
}

export function formulaMoney(n: FormulaNode, ref: (id: string) => Money): Money {
  const M = (x: FormulaNode) => formulaMoney(x, ref);
  switch (n.k) {
    case "num": return ANY;
    case "str": case "bool": return NONE;
    case "ref": return ref(n.f);
    case "neg": return M(n.a);
    case "bin":
      switch (n.op) {
        case "+": case "-": return same(M(n.a), M(n.b));
        case "*": return times(M(n.a), M(n.b));
        case "/": return over(M(n.a), M(n.b));
        default: return NONE;
      }
    case "call":
      switch (n.fn) {
        case "IF": return n.args.slice(1).map(M).reduce(same, ANY);
        case "MIN": case "MAX": return n.args.map(M).reduce(same, ANY);
        case "ROUND": case "ABS": return n.args[0] ? M(n.args[0]) : NONE;
        case "BLANK": return ANY;
        case "LEN": case "DAYS": return SCALAR;
        default: return NONE;
      }
  }
}

/** The currency a numeric formula's answer is in, or null (a plain number, mixed currencies, or no money at all). */
export function formulaCurrency(n: FormulaNode, ref: (id: string) => Money): string | null {
  const m = formulaMoney(n, ref);
  return m.k === "money" ? m.code : null;
}
