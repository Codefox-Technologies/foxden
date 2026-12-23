/**
 * One small read-only `SELECT`, read into a tree of the agent's words. Nothing here is SQL that runs: `compile.ts`
 * looks each name up in what the product publishes. An unknown word is refused where it stands, so there is no
 * list of forbidden things to keep complete. No import, no clock, no zone.
 */

/** A query's text, in characters. A thousand ids in an `in (...)` fit. */
export const QUERY_MAX_CHARS = 50_000;
/** Record types in one query, those inside `exists` included. */
export const SOURCES_MAX = 5;
/** Brackets, `not` and `exists` inside one another. */
export const NESTING_MAX = 8;
export const IN_MAX = 1_000;
/** Comparisons in one query. They are read on the server's own thread. */
export const COMPARISONS_MAX = 200;
/** Columns in a select, a group by or an order by. */
export const COLUMNS_MAX = 40;

/** What is wrong with a query, for the agent that wrote it: where, what, and what would be right. */
export class QueryError extends Error {
  /** `slow`: it was sound, and took too long or found no place to run. */
  readonly code: "invalid" | "slow";
  constructor(message: string, code: "invalid" | "slow" = "invalid") {
    super(message);
    this.code = code;
  }
}

/** An error at a place in the query: `line 2, column 7: ...`. */
export function errorAt(text: string, at: number, message: string): QueryError {
  const before = text.slice(0, at).split("\n");
  return new QueryError(`line ${before.length}, column ${before.at(-1)!.length + 1}: ${message}`);
}

export type Unit = "day" | "week" | "month";
export type AggregateFn = "count" | "sum" | "avg" | "min" | "max";
export type Comparison = "=" | "<>" | "<" | "<=" | ">" | ">=";

/** A field as written: `d.owner_id`, `owner_id`, `d.custom.renewal_risk`. */
export interface FieldRef {
  k: "field";
  path: string[];
  at: number;
}
/** A moment worked out before the query runs: `today()`, `month_start(-1)`, `now() - interval '2 hours'`. */
export interface MomentRef {
  k: "moment";
  from: "now" | "day" | "week" | "month";
  /** Whole days, weeks or months from there; nothing for `now`. */
  offset: number;
  /** `- interval '2 hours'`, in order. */
  shifts: Array<{ n: number; unit: "hour" | Unit }>;
  at: number;
}
export type Literal =
  | { k: "text"; value: string; at: number }
  /** As written, so a long one loses no digit. */
  | { k: "number"; value: string; at: number }
  | { k: "boolean"; value: boolean; at: number }
  | { k: "null"; at: number }
  /** `me()`: the person asking. */
  | { k: "me"; at: number };
export type Expr =
  | FieldRef
  | MomentRef
  | Literal
  | { k: "bucket"; unit: Unit; of: FieldRef; at: number }
  | { k: "aggregate"; fn: AggregateFn; distinct: boolean; of: Extract<Expr, { k: "field" | "bucket" }> | null; filter: Condition | null; at: number };

export type Condition =
  | { k: "and" | "or"; parts: Condition[]; at: number }
  | { k: "not"; of: Condition; at: number }
  | { k: "compare"; op: Comparison; left: Expr; right: Expr; at: number }
  | { k: "in"; not: boolean; of: Expr; values: Expr[]; at: number }
  | { k: "like"; not: boolean; anyCase: boolean; of: Expr; pattern: string; at: number }
  | { k: "between"; not: boolean; of: Expr; low: Expr; high: Expr; at: number }
  | { k: "is"; not: boolean; of: Expr; value: boolean | null; at: number }
  | { k: "exists"; source: Source; where: Condition | null; at: number }
  /** A yes/no field on its own: `where do_not_call`. */
  | { k: "true"; of: FieldRef; at: number };

export interface Source {
  app: string;
  type: string;
  alias: string;
  at: number;
}
export interface Join extends Source {
  left: boolean;
  on: Condition;
}
export interface SelectItem {
  expr: Expr;
  as: string | null;
}
export interface OrderItem {
  expr: Expr;
  desc: boolean;
  /** As asked; unset, empty values come last either way. */
  nullsFirst: boolean | null;
}
export interface Query {
  text: string;
  distinct: boolean;
  select: SelectItem[];
  from: Source;
  joins: Join[];
  where: Condition | null;
  groupBy: Expr[];
  having: Condition | null;
  orderBy: OrderItem[];
  limit: number | null;
  offset: number;
  /** Every record type named, each once, `exists` included. */
  sources: Source[];
}

type Token = { t: "word" | "quoted" | "text" | "number" | "symbol" | "end"; v: string; at: number };

const SYMBOL = /^(?:<>|!=|<=|>=|::|[(),.;*=<>+\-/%|])/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}/;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  const quoted = (mark: string, what: string): string => {
    let out = "";
    for (let i = at + 1; ; i++) {
      if (i >= text.length) throw errorAt(text, at, `this ${what} is never closed.`);
      if (text[i] !== mark) out += text[i];
      else if (text[i + 1] === mark) out += text[i++];
      else {
        at = i + 1;
        return out;
      }
    }
  };
  while (at < text.length) {
    const start = at;
    const c = text[at]!;
    const rest = text.slice(at, at + 80);
    if (/\s/.test(c)) at++;
    else if (rest.startsWith("--")) at = text.indexOf("\n", at) < 0 ? text.length : text.indexOf("\n", at);
    else if (rest.startsWith("/*")) {
      const end = text.indexOf("*/", at + 2);
      if (end < 0) throw errorAt(text, at, "this comment is never closed.");
      at = end + 2;
    } else if (c === "'") tokens.push({ t: "text", v: quoted("'", "text"), at: start });
    else if (c === '"') {
      const v = quoted('"', "name");
      if (!NAME.test(v) || NAME.exec(v)![0] !== v) throw errorAt(text, start, `"..." is a name here, of letters, digits and _. Text goes in single quotes: '...'.`);
      tokens.push({ t: "quoted", v, at: start });
    } else if (/[0-9]/.test(c)) {
      const v = /^\d+(?:\.\d+)?/.exec(rest)![0];
      if (v.length > 30 || /^[A-Za-z_]/.test(text.slice(at + v.length))) throw errorAt(text, start, "this is not a number the query can take.");
      tokens.push({ t: "number", v, at: start });
      at += v.length;
    } else if (NAME.test(rest)) {
      const v = NAME.exec(rest)![0];
      if (/^[A-Za-z0-9_]/.test(text.slice(at + v.length))) throw errorAt(text, start, "this name is too long.");
      tokens.push({ t: "word", v, at: start });
      at += v.length;
    } else {
      const v = SYMBOL.exec(rest)?.[0];
      if (!v) throw errorAt(text, start, `${JSON.stringify(String.fromCodePoint(text.codePointAt(at)!))} has no meaning here.`);
      tokens.push({ t: "symbol", v: v === "!=" ? "<>" : v, at: start });
      at += v.length;
    }
  }
  tokens.push({ t: "end", v: "", at: text.length });
  return tokens;
}

/** Words that end a name: never an alias, never a field unless in double quotes. */
const RESERVED = new Set(
  "select distinct from join inner left right full cross outer on where and or not in like ilike between is null true false exists group by having order asc desc nulls limit offset as union intersect except with case when then else end over filter fetch window natural using any all some".split(" "),
);

/** What to write instead of SQL this does not take. */
const INSTEAD: Record<string, string> = {
  with: "with is not taken. Write one select, or two queries in the script.",
  union: "union is not taken. Run two queries.",
  intersect: "intersect is not taken. Use exists (...).",
  except: "except is not taken. Use not exists (...).",
  case: "case is not taken. To count some of the rows, write count(*) filter (where ...).",
  over: "window functions are not taken. Group instead, or work it out from the rows with jq.",
  right: "only join and left join are taken.",
  full: "only join and left join are taken.",
  cross: "only join and left join are taken, each along a link.",
  natural: "only join and left join are taken, each with on.",
  using: "write on a.x = b.id, not using (...).",
  fetch: "write limit n.",
  for: "a query only reads.",
};
const FUNCTIONS =
  "count, sum, avg, min, max (each with filter (where ...) if wanted), day(x), week(x), month(x), today(), days_ago(n), week_start(n), month_start(n), now(), me()";
const FUNCTION_INSTEAD: Record<string, string> = {
  lower: "For any case, compare with ilike.",
  upper: "For any case, compare with ilike.",
  coalesce: "Say `is null` for an empty value.",
  extract: "Group by day(x), week(x) or month(x).",
  date_part: "Group by day(x), week(x) or month(x).",
  to_char: "day(x), week(x) and month(x) answer YYYY-MM-DD.",
  round: "Round in jq.",
  row_number: "Window functions are not taken.",
};
const MOMENTS: Record<string, { from: MomentRef["from"]; sign: 1 | -1; takes: boolean }> = {
  today: { from: "day", sign: 1, takes: false },
  current_date: { from: "day", sign: 1, takes: false },
  now: { from: "now", sign: 1, takes: false },
  current_timestamp: { from: "now", sign: 1, takes: false },
  days_ago: { from: "day", sign: -1, takes: true },
  week_start: { from: "week", sign: 1, takes: true },
  month_start: { from: "month", sign: 1, takes: true },
};
const UNITS: Record<string, Unit> = { day: "day", date: "day", week: "week", month: "month" };
const isAggregate = (word: string): word is AggregateFn => ["count", "sum", "avg", "min", "max"].includes(word);
/** The furthest a helper or an interval may reach, in its own unit. */
const REACH_MAX = 10_000;

class Parser {
  private readonly text: string;
  private readonly tokens: Token[];
  private i = 0;
  private depth = 0;
  private comparisons = 0;
  readonly sources: Source[] = [];
  constructor(text: string) {
    this.text = text;
    this.tokens = tokenize(text);
  }

  private get now(): Token {
    return this.tokens[this.i]!;
  }
  private word(offset = 0): string {
    const token = this.tokens[Math.min(this.i + offset, this.tokens.length - 1)]!;
    return token.t === "word" ? token.v.toLowerCase() : "";
  }
  private symbol(offset = 0): string {
    const token = this.tokens[Math.min(this.i + offset, this.tokens.length - 1)]!;
    return token.t === "symbol" ? token.v : "";
  }
  private take(): Token {
    const token = this.now;
    if (token.t !== "end") this.i++;
    return token;
  }
  private eat(word: string): boolean {
    if (this.word() !== word) return false;
    this.i++;
    return true;
  }
  private eatSymbol(symbol: string): boolean {
    if (this.symbol() !== symbol) return false;
    this.i++;
    return true;
  }
  private fail(message: string, at = this.now.at): never {
    throw errorAt(this.text, at, message);
  }
  /** The next word is not what goes here: its own advice when there is any. */
  private unexpected(wanted: string): never {
    const instead = INSTEAD[this.word()];
    if (instead) this.fail(instead);
    this.fail(this.now.t === "end" ? `the query ends here; ${wanted} was expected.` : `${wanted} was expected, not ${JSON.stringify(this.now.v.slice(0, 40))}.`);
  }
  private need(word: string, wanted = word): void {
    if (!this.eat(word)) this.unexpected(wanted);
  }
  private needSymbol(symbol: string, wanted = `"${symbol}"`): void {
    if (!this.eatSymbol(symbol)) this.unexpected(wanted);
  }
  private name(wanted: string): Token {
    if (this.now.t === "quoted" || (this.now.t === "word" && !RESERVED.has(this.word()))) return this.take();
    return this.unexpected(wanted);
  }
  private nested<T>(read: () => T): T {
    if (++this.depth > NESTING_MAX) this.fail(`conditions and functions go at most ${NESTING_MAX} deep.`);
    const out = read();
    this.depth--;
    return out;
  }
  private list<T>(read: () => T, max = COLUMNS_MAX): T[] {
    const at = this.now.at;
    const out = [read()];
    while (this.eatSymbol(",")) out.push(read());
    if (out.length > max) this.fail(`at most ${max.toLocaleString("en-US")} go here.`, at);
    return out;
  }

  query(): Query {
    if (this.word() && this.word() !== "select" && !INSTEAD[this.word()]) this.fail("a query only reads: it starts with select.");
    this.need("select");
    const distinct = this.eat("distinct");
    const select = this.list(() => this.item());
    this.need("from", "from <app>.<type>");
    const from = this.source();
    const joins: Join[] = [];
    for (;;) {
      if (this.symbol() === ",") this.fail("join record types with join ... on ..., not a comma.");
      const left = this.eat("left");
      if (left) this.eat("outer");
      else this.eat("inner");
      if (!this.eat("join")) {
        if (left) this.unexpected("join");
        break;
      }
      const source = this.source();
      this.need("on", "on <the link>, e.g. on t.deal_id = d.id");
      joins.push({ ...source, left, on: this.condition() });
    }
    const where = this.eat("where") ? this.condition() : null;
    let groupBy: Expr[] = [];
    if (this.eat("group")) {
      this.need("by");
      groupBy = this.list(() => this.expr());
    }
    const having = this.eat("having") ? this.condition() : null;
    let orderBy: OrderItem[] = [];
    if (this.eat("order")) {
      this.need("by");
      orderBy = this.list(() => this.order());
    }
    let limit: number | null = null;
    let offset = 0;
    while (this.word() === "limit" || this.word() === "offset") {
      const which = this.take().v.toLowerCase();
      const n = this.whole(`${which} takes a whole number`, 1_000_000);
      if (which === "limit") limit = n;
      else offset = n;
    }
    this.eatSymbol(";");
    if (this.now.t !== "end") {
      if (this.tokens[this.i - 1]?.v === ";") this.fail("one query at a time: nothing may follow the ;.");
      this.unexpected("the end of the query");
    }
    return { text: this.text, distinct, select, from, joins, where, groupBy, having, orderBy, limit, offset, sources: this.sources };
  }

  private item(): SelectItem {
    if (this.symbol() === "*") this.fail("name the fields you want; foxden schema <app>.<type> lists them.");
    const expr = this.expr();
    if (this.eat("as")) return { expr, as: this.name("a name").v };
    return { expr, as: this.now.t === "quoted" || (this.now.t === "word" && !RESERVED.has(this.word())) ? this.take().v : null };
  }

  private source(): Source {
    if (this.symbol() === "(") this.fail("a select inside from is not taken. Join the record types, or run two queries.");
    const first = this.name("a record type such as fennec.deal");
    if (!this.eatSymbol(".")) this.fail(`write the app too, as in fennec.${first.v.toLowerCase()}; foxden schema lists the record types.`, first.at);
    const type = this.name("a record type").v.toLowerCase();
    const alias = this.eat("as") || this.now.t === "quoted" || (this.now.t === "word" && !RESERVED.has(this.word())) ? this.name("a name").v : type;
    const source: Source = { app: first.v.toLowerCase(), type, alias, at: first.at };
    this.sources.push(source);
    if (this.sources.length > SOURCES_MAX) this.fail(`a query names at most ${SOURCES_MAX} record types, the ones in exists included.`, first.at);
    return source;
  }

  private order(): OrderItem {
    const expr = this.expr();
    const desc = this.eat("desc");
    if (!desc) this.eat("asc");
    if (!this.eat("nulls")) return { expr, desc, nullsFirst: null };
    if (this.word() !== "first" && this.word() !== "last") this.unexpected("first or last");
    return { expr, desc, nullsFirst: this.take().v.toLowerCase() === "first" };
  }

  private whole(what: string, max: number): number {
    const token = this.take();
    if (token.t !== "number" || !/^\d+$/.test(token.v) || Number(token.v) > max) this.fail(`${what}, ${max.toLocaleString("en-US")} at most.`, token.at);
    return Number(token.v);
  }
  private signed(what: string): number {
    const minus = this.eatSymbol("-");
    const n = this.whole(what, REACH_MAX);
    return minus && n ? -n : n;
  }

  private condition(): Condition {
    return this.chain("or", () => this.chain("and", () => this.negated()));
  }
  private chain(k: "and" | "or", read: () => Condition): Condition {
    const at = this.now.at;
    const parts = [read()];
    while (this.eat(k)) parts.push(read());
    return parts.length === 1 ? parts[0]! : { k, parts, at };
  }
  private negated(): Condition {
    const at = this.now.at;
    if (this.eat("not")) return this.nested(() => ({ k: "not", of: this.negated(), at }));
    if (this.eat("exists")) return this.nested(() => this.exists(at));
    if (this.symbol() === "(") {
      this.take();
      if (this.word() === "select") this.fail("a select here is not taken; write [not] exists (select 1 from ... where <the link>).");
      const inner = this.nested(() => this.condition());
      this.needSymbol(")");
      return inner;
    }
    return this.predicate();
  }
  private exists(at: number): Condition {
    this.needSymbol("(");
    this.need("select");
    // What it selects says nothing: 1, * or a field. A count would make it always true.
    if (!this.eatSymbol("*") && this.expr().k === "aggregate") this.fail("exists asks whether there is a row: write exists (select 1 from ...).", at);
    this.need("from");
    const source = this.source();
    if (["join", "left", "inner"].includes(this.word())) this.fail("exists reads one record type. Put another exists inside its where for the next one.");
    const where = this.eat("where") ? this.condition() : null;
    this.needSymbol(")");
    return { k: "exists", source, where, at };
  }

  private predicate(): Condition {
    if (++this.comparisons > COMPARISONS_MAX) this.fail(`a query makes at most ${COMPARISONS_MAX} comparisons; look for many values with in (...).`);
    const of = this.expr();
    const at = this.now.at;
    const op = this.symbol();
    if (["=", "<>", "<", "<=", ">", ">="].includes(op)) {
      this.take();
      if (["any", "all", "some"].includes(this.word())) this.fail("write in (...).");
      if (this.symbol() === "(") this.fail("a select here is not taken. Join the record type, or run two queries.");
      return { k: "compare", op: op as Comparison, left: of, right: this.expr(), at };
    }
    if (this.eat("is")) {
      const not = this.eat("not");
      if (this.eat("null")) return { k: "is", not, of, value: null, at };
      if (this.word() !== "true" && this.word() !== "false") this.unexpected("null, true or false");
      return { k: "is", not, of, value: this.take().v.toLowerCase() === "true", at };
    }
    const not = this.eat("not");
    if (this.eat("in")) {
      this.needSymbol("(");
      if (this.word() === "select") this.fail(`write ${not ? "not " : ""}exists (select 1 from ... where <the link>) instead of ${not ? "not " : ""}in (select ...).`);
      const values = this.list(() => this.expr(), IN_MAX);
      this.needSymbol(")");
      return { k: "in", not, of, values, at };
    }
    if (this.word() === "like" || this.word() === "ilike") {
      const anyCase = this.take().v.toLowerCase() === "ilike";
      const pattern = this.take();
      if (pattern.t !== "text") this.fail("like takes text in single quotes, with % for anything: '%acme%'.", pattern.at);
      if (pattern.v.length > 200) this.fail("a like pattern is at most 200 characters.", pattern.at);
      // Postgres raises on this one, and only when a row gets that far: the one way a filter could fail on data.
      if (/(?:^|[^\\])(?:\\\\)*\\$/.test(pattern.v)) this.fail("a like pattern does not end in a single backslash.", pattern.at);
      return { k: "like", not, anyCase, of, pattern: pattern.v, at };
    }
    if (this.eat("between")) {
      const low = this.expr();
      this.need("and");
      return { k: "between", not, of, low, high: this.expr(), at };
    }
    if (not || of.k !== "field") this.unexpected("a comparison (=, <>, <, >, in, like, between, is null)");
    // `d.x + 1 > 2` stops here, on the sign.
    if (["+", "-", "*", "/", "%", "|"].includes(this.symbol())) this.arithmetic();
    return { k: "true", of, at: of.at };
  }

  private arithmetic(): never {
    this.fail("arithmetic is not taken. Select the numbers and work it out with jq.");
  }

  private expr(): Expr {
    const expr = this.value();
    if (this.eatSymbol("::")) {
      const to = this.take();
      if (expr.k === "field" && to.v.toLowerCase() === "date") return { k: "bucket", unit: "day", of: expr, at: expr.at };
      this.fail("only ::date is taken, on a date or a time.", to.at);
    }
    if (expr.k === "moment") {
      while (this.symbol() === "+" || this.symbol() === "-") {
        const sign = this.take().v === "-" ? -1 : 1;
        expr.shifts.push(this.shift(sign, expr.from !== "now"));
      }
    }
    if (["+", "-", "*", "/", "%", "|"].includes(this.symbol())) this.arithmetic();
    return expr;
  }

  private shift(sign: number, plainDays: boolean): MomentRef["shifts"][number] {
    if (plainDays && this.now.t === "number") return { n: sign * this.whole("this takes whole days", REACH_MAX), unit: "day" };
    this.need("interval", "interval '7 days'");
    const said = this.take();
    const m = said.t === "text" ? /^\s*(\d{1,4})\s*(hour|day|week|month|year)s?\s*$/i.exec(said.v) : null;
    if (!m) this.fail("write interval '7 days': a whole number of hours, days, weeks, months or years.", said.at);
    const unit = m[2]!.toLowerCase();
    return unit === "year" ? { n: sign * Number(m[1]) * 12, unit: "month" } : { n: sign * Number(m[1]), unit: unit as "hour" | Unit };
  }

  private value(): Expr {
    const at = this.now.at;
    if (this.symbol() === "-" || this.now.t === "number") {
      const minus = this.eatSymbol("-");
      const token = this.take();
      if (token.t !== "number") this.fail("a number was expected after -.", token.at);
      return { k: "number", value: `${minus ? "-" : ""}${token.v}`, at };
    }
    if (this.now.t === "text") return { k: "text", value: this.take().v, at };
    if (this.symbol() === "(") this.fail("brackets go around conditions, not around a value.");
    const word = this.word();
    if (word === "null") return this.take(), { k: "null", at };
    if (word === "true" || word === "false") return this.take(), { k: "boolean", value: word === "true", at };
    // `date '2026-12-01'`, as Postgres writes one.
    if ((word === "date" || word === "timestamp" || word === "timestamptz") && this.tokens[this.i + 1]?.t === "text") {
      this.take();
      return { k: "text", value: this.take().v, at };
    }
    if (word === "interval") this.fail("an interval goes after a moment: today() - interval '7 days'.");
    if (word && (this.symbol(1) === "(" || word === "current_date" || word === "current_timestamp")) return this.nested(() => this.call(word, at));
    const first = this.name("a field or a value");
    const path = [first.v];
    while (this.eatSymbol(".")) {
      if (this.symbol() === "*") this.fail("name the fields you want.");
      path.push(this.name("a field").v);
    }
    return { k: "field", path, at };
  }

  private call(word: string, at: number): Expr {
    this.take();
    const moment = Object.hasOwn(MOMENTS, word) ? MOMENTS[word] : undefined;
    if (moment) {
      let n = 0;
      if (this.eatSymbol("(")) {
        if (moment.takes && this.symbol() !== ")") n = this.signed(`${word}(n) takes a whole number`);
        this.needSymbol(")", moment.takes ? '")"' : `${word}() with nothing inside`);
      }
      return { k: "moment", from: moment.from, offset: n ? moment.sign * n : 0, shifts: [], at };
    }
    this.needSymbol("(");
    if (word === "me") {
      this.needSymbol(")");
      return { k: "me", at };
    }
    if (word === "date_trunc") {
      const unit = this.take();
      const known = unit.t === "text" ? unit.v.toLowerCase() : "";
      if (known !== "day" && known !== "week" && known !== "month") this.fail("date_trunc takes 'day', 'week' or 'month'.", unit.at);
      this.needSymbol(",");
      return this.bucket(known, at);
    }
    if (Object.hasOwn(UNITS, word)) return this.bucket(UNITS[word]!, at);
    if (!isAggregate(word)) {
      this.fail(`there is no ${word.slice(0, 40)}(). ${Object.hasOwn(FUNCTION_INSTEAD, word) ? `${FUNCTION_INSTEAD[word]} ` : ""}The functions are ${FUNCTIONS}.`, at);
    }
    let of: Extract<Expr, { k: "field" | "bucket" }> | null = null;
    const distinct = this.eat("distinct");
    if (this.symbol() === "*" || (word === "count" && !distinct && this.now.t === "number")) {
      if (word !== "count" || distinct) this.fail(`${word} takes a field.`);
      this.take();
    } else {
      if (this.word() === "case") this.fail(INSTEAD.case!);
      const inner = this.expr();
      if (inner.k !== "field" && inner.k !== "bucket") this.fail(`${word} takes a field.`, inner.at);
      of = inner;
    }
    if (distinct && word !== "count") this.fail("distinct goes with count only.", at);
    this.needSymbol(")");
    if (this.word() === "over") this.fail(INSTEAD.over!);
    let filter: Condition | null = null;
    if (this.eat("filter")) {
      this.needSymbol("(");
      this.need("where");
      filter = this.nested(() => this.condition());
      this.needSymbol(")");
    }
    return { k: "aggregate", fn: word, distinct, of, filter, at };
  }

  private bucket(unit: Unit, at: number): Expr {
    const of = this.expr();
    if (of.k !== "field") this.fail(`${unit}() takes a date field; for a moment write today(), days_ago(n), week_start(n) or month_start(n).`, of.at);
    this.needSymbol(")");
    return { k: "bucket", unit, of, at };
  }
}

/** The query as a tree. Throws a `QueryError` that says where it stops making sense. */
export function parseQuery(text: string): Query {
  if (!text.trim()) throw new QueryError("There is no query. Write one: select title from fennec.deal where status = 'open' limit 5");
  if (text.length > QUERY_MAX_CHARS) throw new QueryError(`The query is longer than ${QUERY_MAX_CHARS.toLocaleString("en-US")} characters.`);
  if (text.includes("\0") || !text.isWellFormed()) throw new QueryError("The query is not plain UTF-8 text.");
  return new Parser(text).query();
}

/** The record types a query names, each once, as `query.<type>` is checked and recorded. */
export const typesOf = (query: Query): string[] => [...new Set(query.sources.map((s) => s.type))];
