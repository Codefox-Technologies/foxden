/**
 * A parsed query as one Postgres statement. The agent's text is in it only as bound parameters: tables and columns
 * are the product's own expressions, the names in between are made up here (`t0`, `f1`, `o2`), and every operator
 * is written in this file.
 * Each record type is read as `(SELECT its fields WHERE base AND visible)`, and everything the agent asked for
 * stands outside that.
 * A date with no time means that whole day on the business clock: `<= '2026-12-31'` takes in the 31st. Both ends
 * are worked out here, so no row's value is ever cast.
 */
import { sql, type SQL } from "drizzle-orm";
import { isTimeZone, zoneWallClock, zoneWallToUtc } from "../time/zone.ts";
import type { FieldKind, QueryClock } from "./contract.ts";
import { fold, nearest } from "./names.ts";
import { errorAt, type Comparison, type Condition, type Expr, type FieldRef, type Literal, type MomentRef, type Query, type SelectItem, type Source, type Unit } from "./parse.ts";
import type { QueryField, RecordType } from "./record-type.ts";

/** Rows an answer holds when the query names no limit, and the most it ever holds. */
export const ROWS_DEFAULT = 200;
export const ROWS_MAX = 1_000;
/** Characters of one text value; the rest is cut and the answer says so. */
const TEXT_MAX = 2_000;
/** Values nobody uses that an answer remarks on. */
const UNKNOWN_SHOWN = 5;
/** Characters of text the database may send for one answer: many rows of many texts get less of each. */
const TEXT_ALL_MAX = 8_000_000;

/** A record type made ready for one person: its fields and which rows they see. */
export interface LoadedType {
  type: Pick<RecordType<never>, "name" | "from" | "base" | "leavesOut" | "links">;
  fields: readonly QueryField[];
  visible: SQL;
}

export interface CompiledQuery {
  statement: SQL;
  /** What the answer calls each column, and what it holds. The statement calls them `o0`, `o1`. */
  columns: Array<{ name: string; kind: FieldKind }>;
  /** Rows to give; the statement asks for one more, to know whether there are any. */
  take: number;
  /** Characters kept of a text value; the statement asks for one more, to know whether there are any. */
  clip: number;
  notes: string[];
}

type Name = ReturnType<typeof sql.identifier>;
interface Src {
  alias: string;
  at: number;
  loaded: LoadedType;
  /** `t0`: what the statement calls it. */
  id: Name;
  index: number;
  /** The fields this query reads, with what the statement calls each. */
  used: Map<QueryField, Name>;
}
/** The record types a name may mean, nearest first: an `exists` sees its own, then the ones around it. */
interface Scope {
  sources: Src[];
  outer: Scope | null;
}
interface Place {
  scope: Scope;
  /** Whether `count(...)` and the like may stand here. */
  aggregates: boolean;
  /** Set once rows are grouped: a field outside an aggregate must be one of these. */
  groups: ReadonlySet<string> | null;
}
/** Something with a value per row or per group. */
interface Value {
  sql: SQL;
  kind: FieldKind;
  /** The same for two spellings of one thing. */
  key: string;
  /** Set for a field as it is. */
  field: QueryField | null;
  src: Src | null;
  /** What people would call it. */
  name: string;
  /** For `month(x)` and the like. */
  unit?: Unit;
}
type Constant = MomentRef | Literal;
type Day = { day: string };
/** `fraction`: the digits of a second as they were written, which a millisecond cannot hold. */
type Instant = { instant: number; fraction?: string };

const OPERATORS: Record<Comparison, SQL> = { "=": sql`=`, "<>": sql`<>`, "<": sql`<`, "<=": sql`<=`, ">": sql`>`, ">=": sql`>=` };
const FLIPPED: Record<Comparison, Comparison> = { "=": "=", "<>": "<>", "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
const UNIT: Record<Unit, SQL> = { day: sql.raw("'day'"), week: sql.raw("'week'"), month: sql.raw("'month'") };
const KIND_WORD: Record<FieldKind, string> = { text: "text", number: "a number", money: "money", boolean: "yes or no", date: "a date", datetime: "a time" };
const isConstant = (e: Expr): e is Constant => ["moment", "text", "number", "boolean", "null", "me"].includes(e.k);
const isNumber = (kind: FieldKind) => kind === "number" || kind === "money";
const conjuncts = (c: Condition | null): Condition[] => (c === null ? [] : c.k === "and" ? c.parts.flatMap(conjuncts) : [c]);
const and = (parts: SQL[]): SQL => (parts.length ? sql.join(parts.map((p) => sql`(${p})`), sql` AND `) : sql`TRUE`);

const DAY_MS = 86_400_000;
const isoDay = (utc: number): string => new Date(utc).toISOString().slice(0, 10);
function dayMs(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m || Number(m[1]) < 1900 || Number(m[1]) > 2200) return null;
  const at = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isoDay(at) === day ? at : null;
}
/** The first day of the week or month a day falls in. */
function startOf(unit: Unit, utc: number, weekStart: number): number {
  if (unit === "week") return utc - ((new Date(utc).getUTCDay() - weekStart + 7) % 7) * DAY_MS;
  return unit === "month" ? Date.UTC(new Date(utc).getUTCFullYear(), new Date(utc).getUTCMonth(), 1) : utc;
}
/**
 * Where the clocks change at midnight it is not 00:00, or is the first of two: the answer is the one from which
 * Postgres too says it is that day.
 */
function midnight(zone: string, day: string): number {
  const starts = dayMs(day)!;
  const guess = zoneWallToUtc(zone, starts);
  if (zoneWallClock(zone, guess) === starts && zoneWallClock(zone, guess - 1_000) < starts) return guess;
  // No zone is further than 14 hours ahead or 12 behind.
  let before = starts - 15 * 3_600_000;
  let from = starts + 13 * 3_600_000;
  while (from - before > 1_000) {
    const middle = Math.floor((before + from) / 2_000) * 1_000;
    if (zoneWallClock(zone, middle) < starts) before = middle;
    else from = middle;
  }
  return from;
}
const addDays = (day: string, n: number): string => isoDay(dayMs(day)! + n * DAY_MS);
/** The same day of another month, or its last when it is shorter. */
function addMonths(utc: number, n: number): number {
  const d = new Date(utc);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0)).getUTCDate();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, Math.min(d.getUTCDate(), last), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
}

class Compiler {
  private readonly query: Query;
  private readonly types: ReadonlyMap<string, LoadedType>;
  private readonly clock: QueryClock;
  private readonly zone: SQL;
  private readonly notes = new Set<string>();
  private count = 0;
  private unknown = 0;
  /** Each join as "this row holds the id of that one", to tell which rows a join repeats. */
  private readonly points = new Map<number, Set<number>>();

  constructor(query: Query, types: ReadonlyMap<string, LoadedType>, clock: QueryClock) {
    if (!isTimeZone(clock.zone) || !Number.isInteger(clock.weekStart)) throw new Error("the query's clock is not one");
    this.query = query;
    this.types = types;
    this.clock = clock;
    // The server's own setting, written out so that a bucket reads the same in SELECT and GROUP BY.
    this.zone = sql.raw(`'${clock.zone.replace(/'/g, "''")}'`);
  }
  private fail(at: number, message: string): never {
    throw errorAt(this.query.text, at, message);
  }

  compile(): CompiledQuery {
    const q = this.query;
    const scope: Scope = { sources: [this.open(q.from)], outer: null };
    const joins = q.joins.map((join) => {
      const src = this.open(join, scope);
      const linked = this.link(join.on, src, scope.sources, `join ${q.from.app}.${join.type}`);
      this.points.set(linked.from, (this.points.get(linked.from) ?? new Set()).add(linked.to));
      scope.sources.push(src);
      if (!join.left) this.hides(src, "a row joined to one of those is not in this answer; left join keeps it.");
      return { src, left: join.left, on: this.condition(join.on, { scope, aggregates: false, groups: null }) };
    });
    const where = q.where && this.condition(q.where, { scope, aggregates: false, groups: null });

    const byName = (e: Expr): Expr => {
      if (e.k === "number") {
        const item = /^\d+$/.test(e.value) ? q.select[Number(e.value) - 1] : undefined;
        return item?.expr ?? this.fail(e.at, `there is no column ${e.value} in the select.`);
      }
      return e;
    };
    /** An output name goes first, as Postgres reads ORDER BY; in GROUP BY a field of that name does. */
    const named = (e: Expr, fieldFirst: boolean): Expr => {
      if (e.k !== "field" || e.path.length !== 1 || (fieldFirst && this.lookup(e.path[0]!, scope.sources).length)) return byName(e);
      const called = (s: SelectItem) => s.as ?? (s.expr.k === "aggregate" ? s.expr.fn : s.expr.k === "bucket" ? s.expr.unit : null);
      return q.select.find((s) => called(s)?.toLowerCase() === e.path[0]!.toLowerCase())?.expr ?? e;
    };
    const rows: Place = { scope, aggregates: false, groups: null };
    const grouping = q.groupBy.map((e) => this.value(named(e, true), rows));
    const aggregated = q.select.some((s) => s.expr.k === "aggregate") || q.having !== null || q.orderBy.some((o) => named(o.expr, false).k === "aggregate");
    if (q.distinct) {
      if (aggregated || grouping.length) this.fail(0, "distinct goes with plain fields; a group by already gives each group once.");
      grouping.push(...q.select.map((s) => this.value(s.expr, rows)));
    }
    const grouped = aggregated || grouping.length > 0;
    const groups = new Map(grouping.map((v) => [v.key, v]));
    const place: Place = { scope, aggregates: true, groups: grouped ? new Set(groups.keys()) : null };

    const columns: CompiledQuery["columns"] = [];
    const selected = q.select.map((item) => {
      if (isConstant(item.expr)) this.fail(item.expr.at, "select a field or a count, not a fixed value.");
      const value = this.value(item.expr, place);
      const name = item.as ?? value.name;
      if (columns.some((c) => c.name === name)) this.fail(item.expr.at, `two columns are called ${name}; name one with as, e.g. ${value.src ? `${value.src.alias}_` : "other_"}${name}.`);
      columns.push({ name, kind: value.kind });
      if (value.field?.authored) this.notes.add("authored");
      return value;
    });
    const having = q.having && this.condition(q.having, place);
    const order = q.orderBy.map((o) => {
      const value = this.value(named(o.expr, false), place);
      const nullsFirst = o.nullsFirst ?? false;
      return sql`${value.sql} ${o.desc ? sql`DESC` : sql`ASC`} ${nullsFirst ? sql`NULLS FIRST` : sql`NULLS LAST`}`;
    });
    // A total order, so that one page never repeats or skips a row of the next.
    const ties = grouped ? [...groups.values()].map((v) => v.sql) : scope.sources.map((s) => this.read(s, this.idOf(s)));
    const take = Math.min(q.limit ?? ROWS_DEFAULT, ROWS_MAX);

    const from = sql.join(
      [this.from(scope.sources[0]!), ...joins.map((j) => sql`${j.left ? sql`LEFT JOIN` : sql`JOIN`} ${this.from(j.src)} ON ${j.on}`)],
      sql` `,
    );
    const clip = Math.min(TEXT_MAX, Math.floor(TEXT_ALL_MAX / (Math.max(1, take) * Math.max(1, selected.filter((v) => v.kind === "text").length))));
    const statement = sql`SELECT ${sql.join(selected.map((v, i) => sql`${this.out(v, clip)} AS ${sql.identifier(`o${i}`)}`), sql`, `)} FROM ${from}${where ? sql` WHERE ${where}` : sql``}${
      grouping.length ? sql` GROUP BY ${sql.join([...groups.values()].map((v) => v.sql), sql`, `)}` : sql``
    }${having ? sql` HAVING ${having}` : sql``}${order.length || ties.length ? sql` ORDER BY ${sql.join([...order, ...ties], sql`, `)}` : sql``} LIMIT ${take + 1} OFFSET ${q.offset}`;
    return { statement, columns, take, clip, notes: [...this.notes] };
  }

  private open(source: Source, scope?: Scope): Src {
    const loaded = this.types.get(source.type);
    if (!loaded) this.fail(source.at, `there is no ${source.app}.${source.type}.`);
    const taken = scope?.sources.find((s) => s.alias.toLowerCase() === source.alias.toLowerCase());
    if (taken) this.fail(source.at, `two record types are called ${source.alias}; name each, as in ${source.app}.${source.type} ${source.type[0]}2.`);
    const index = this.count++;
    return { alias: source.alias, at: source.at, loaded, index, id: sql.identifier(`t${index}`), used: new Map() };
  }
  /** The rows this person sees of a type, with the fields the query reads. Called last, when those are known. */
  private from(src: Src): SQL {
    const { type, visible } = src.loaded;
    const fields = [...src.used].map(([field, as]) => sql`${field.sql} AS ${as}`);
    return sql`(SELECT ${fields.length ? sql.join(fields, sql`, `) : sql`1 AS one`} FROM ${type.from} WHERE ${and([...(type.base ? [type.base] : []), visible])}) AS ${src.id}`;
  }
  private read(src: Src, field: QueryField): SQL {
    let as = src.used.get(field);
    if (!as) {
      as = sql.identifier(`f${src.used.size}`);
      src.used.set(field, as);
    }
    return sql`${src.id}.${as}`;
  }
  private hides(src: Src, what: string): void {
    const { name, leavesOut } = src.loaded.type;
    if (leavesOut) this.notes.add(`${this.query.from.app}.${name} leaves out ${leavesOut}: ${what}`);
  }
  private idOf = (src: Src): QueryField => src.loaded.fields.find((f) => f.name === "id")!;

  /** The link a join or an exists stands on: one `a.x = b.id` among its conditions, declared by either side. */
  private link(on: Condition | null, src: Src, others: Src[], what: string): { from: number; to: number } {
    const scope: Scope = { sources: [...others, src], outer: null };
    for (const c of conjuncts(on)) {
      if (c.k !== "compare" || c.op !== "=" || c.left.k !== "field" || c.right.k !== "field") continue;
      const [a, b] = [this.find(c.left, scope), this.find(c.right, scope)];
      if ((a.src === src) === (b.src === src)) continue;
      for (const [from, to] of [[a, b], [b, a]] as const) {
        if (to.field.name === "id" && from.src.loaded.type.links.some((l) => l.field === from.field.name && l.to === to.src.loaded.type.name)) {
          return { from: from.src.index, to: to.src.index };
        }
      }
    }
    const ways = others.flatMap((o) => [
      ...src.loaded.type.links.filter((l) => l.to === o.loaded.type.name).map((l) => `${src.alias}.${l.field} = ${o.alias}.id`),
      ...o.loaded.type.links.filter((l) => l.to === src.loaded.type.name).map((l) => `${o.alias}.${l.field} = ${src.alias}.id`),
    ]);
    return this.fail(
      src.at,
      ways.length ? `${what} stands on a link: ${ways.slice(0, 4).join(", or ")}.` : `${what} has no link to ${others.map((o) => o.loaded.type.name).join(", ")}; its schema lists its links.`,
    );
  }

  private lookup(name: string, sources: readonly Src[]): Array<{ src: Src; field: QueryField }> {
    return sources.flatMap((src) => {
      const field = src.loaded.fields.find((f) => f.name === name.toLowerCase()) ?? src.loaded.fields.find((f) => fold(f.name) === fold(name));
      return field ? [{ src, field }] : [];
    });
  }
  private find(ref: FieldRef, scope: Scope): { src: Src; field: QueryField } {
    let path = ref.path;
    let sources: Src[] | null = null;
    for (let s: Scope | null = scope; s && !sources && path.length > 1; s = s.outer) {
      const src = s.sources.find((x) => x.alias.toLowerCase() === path[0]!.toLowerCase());
      if (src) sources = [src];
    }
    if (sources) path = path.slice(1);
    else if (path.length > 1 && path[0]!.toLowerCase() !== "custom") {
      const names = [scope, ...(scope.outer ? [scope.outer] : [])].flatMap((s) => s.sources.map((x) => x.alias));
      this.fail(ref.at, `nothing here is called ${path[0]}; this query has ${names.join(", ")}.`);
    }
    const name = path.join(".");
    for (let s: Scope | null = scope; s; s = s.outer) {
      const found = this.lookup(name, sources ?? s.sources);
      if (found.length === 1) return found[0]!;
      if (found.length > 1) this.fail(ref.at, `${name} is in ${found.map((f) => f.src.alias).join(" and ")}; write ${found.map((f) => `${f.src.alias}.${f.field.name}`).join(" or ")}.`);
      if (sources) break;
    }
    const where = sources ?? scope.sources;
    const fields = where.flatMap((s) => s.loaded.fields);
    const names = [...new Set(fields.map((f) => f.name))];
    const near = nearest(name, names, (n) => fields.find((f) => f.name === n)?.label);
    const of = where.map((s) => `${this.query.from.app}.${s.loaded.type.name}`).join(" or ");
    return this.fail(ref.at, `${of} has no field ${name}. ${near.length ? `Nearest: ${near.join(", ")}. foxden schema ${of.split(" ")[0]} lists them.` : `It has ${names.join(", ")}.`}`);
  }

  private value(e: Expr, place: Place): Value {
    if (isConstant(e)) return this.fail(e.at, "a field goes here, not a fixed value.");
    if (e.k === "aggregate") return this.aggregate(e, place);
    const { src, field } = this.find(e.k === "bucket" ? e.of : e, place.scope);
    const read = this.read(src, field);
    let value: Value;
    if (e.k === "field") value = { sql: read, kind: field.kind, key: `${src.index}.${field.name}`, field, src, name: field.name.replace(/^custom\./, "") };
    else {
      if (field.kind !== "date" && field.kind !== "datetime") this.fail(e.of.at, `${e.unit}() takes a date; ${field.name} is ${KIND_WORD[field.kind]}.`);
      value = { sql: this.bucket(read, field.kind, e.unit), kind: "date", key: `${e.unit}(${src.index}.${field.name})`, field: null, src, name: e.unit, unit: e.unit };
    }
    if (place.groups && !place.groups.has(value.key)) {
      const said = e.k === "bucket" ? `${e.unit}(${field.name})` : field.name;
      this.fail(e.at, `${said} is neither counted nor grouped by. Add it to group by, or wrap it: max(${said}).`);
    }
    return value;
  }

  /** The first day of the day, week or month a value falls in, on the business clock. */
  private bucket(read: SQL, kind: FieldKind, unit: Unit): SQL {
    const local = kind === "date" ? sql`(${read})::timestamp` : sql`(${read} AT TIME ZONE ${this.zone})`;
    // Postgres's week starts on Monday: a later start is shifted in, and back out.
    const shift = sql.raw(String((this.clock.weekStart + 6) % 7));
    return unit === "week" ? sql`((date_trunc('week', ${local} - make_interval(days => ${shift})))::date + ${shift})` : sql`(date_trunc(${UNIT[unit]}, ${local}))::date`;
  }

  private aggregate(e: Extract<Expr, { k: "aggregate" }>, place: Place): Value {
    if (!place.aggregates) this.fail(e.at, `${e.fn}() does not go here: a condition on a count goes in having.`);
    const inside: Place = { scope: place.scope, aggregates: false, groups: null };
    const only = e.filter ? sql` FILTER (WHERE ${this.condition(e.filter, inside)})` : sql``;
    const key = `aggregate@${e.at}`;
    if (!e.of) this.counted(place.scope);
    if (!e.of) return { sql: sql`count(*)${only}`, kind: "number", key, field: null, src: null, name: "count" };
    const of = this.value(e.of, inside);
    const made = (body: SQL, kind: FieldKind): Value => ({ sql: sql`${body}${only}`, kind, key, field: null, src: of.src, name: e.fn });
    if (e.fn === "count" && !e.distinct) {
      this.once(e.at, of, `this would count each more than once. count(distinct ${of.src!.alias}.id) counts each ${of.src!.loaded.type.name} once.`);
    }
    if (e.fn === "count") return made(e.distinct ? sql`count(DISTINCT ${of.sql})` : sql`count(${of.sql})`, "number");
    if (of.kind === "money") this.oneCurrency(e, of, place);
    if (of.field?.authored) this.notes.add("authored");
    if (e.fn === "min" || e.fn === "max") {
      if (of.kind === "boolean") this.fail(e.at, `${of.name} is yes or no: count(*) filter (where ${of.name}).`);
      return made(e.fn === "min" ? sql`min(${of.sql})` : sql`max(${of.sql})`, of.kind);
    }
    if (!isNumber(of.kind)) this.fail(e.at, `${e.fn}() takes a number; ${of.name} is ${KIND_WORD[of.kind]}.`);
    this.once(e.at, of, `this would add ${of.name} more than once. Filter with exists (...) instead of joining, or run two queries.`);
    if (e.fn === "sum") return made(sql`sum(${of.sql})`, of.kind);
    return { ...made(sql``, of.kind), sql: sql`round((avg(${of.sql})${only})::numeric, ${sql.raw(of.kind === "money" ? "0" : "2")})` };
  }

  /** Amounts in two currencies are never put together: the currency is grouped by, or fixed by a filter. */
  private oneCurrency(e: Extract<Expr, { k: "aggregate" }>, of: Value, place: Place): void {
    const currency = of.field?.currency;
    if (!currency || place.groups?.has(`${of.src!.index}.${currency}`)) return;
    const names = (x: Expr) => {
      const found = x.k === "field" ? this.find(x, place.scope) : null;
      return found?.src === of.src && found?.field.name === currency;
    };
    const fixed = (c: Condition) =>
      (c.k === "compare" && c.op === "=" && ((isConstant(c.right) && names(c.left)) || (isConstant(c.left) && names(c.right)))) || (c.k === "in" && !c.not && c.values.length === 1 && names(c.of));
    if ([...conjuncts(this.query.where), ...conjuncts(e.filter)].some(fixed)) return;
    this.fail(e.at, `${of.name} is in more than one currency. Add ${currency} to the select and the group by, or filter by one: ${currency} = 'USD'.`);
  }

  /** Whether a join gives a row of this type more than once: it does unless every other row hangs on this one's links. */
  private repeats(src: Src): boolean {
    const reached = new Set([src.index]);
    for (const i of reached) for (const to of this.points.get(i) ?? []) reached.add(to);
    return reached.size <= this.query.joins.length;
  }
  /** A sum or a count over a row that a join repeats is wrong and looks right. */
  private once(at: number, of: Value, instead: string): void {
    if (this.repeats(of.src!)) this.fail(at, `the join repeats each ${of.src!.loaded.type.name}, so ${instead}`);
  }
  /** `count(*)` counts what the joins make, which is not always what was meant: the answer says which. */
  private counted({ sources }: Scope): void {
    const repeated = sources.filter((s) => this.repeats(s));
    if (!repeated.length) return;
    const each = sources.filter((s) => !repeated.includes(s)).map((s) => s.loaded.type.name)[0] ?? `pair of ${sources.map((s) => s.loaded.type.name).join(" and ")}`;
    this.notes.add(`count(*) counts one for each ${each}. ${repeated.map((s) => `count(distinct ${s.alias}.id) counts each ${s.loaded.type.name} once`).join("; ")}.`);
  }

  private out(v: Value, clip: number): SQL {
    if (v.kind === "text") return sql`left(${v.sql}, ${sql.raw(String(clip + 1))})`;
    if (v.kind === "datetime") return sql`to_char(${v.sql} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
    return v.kind === "boolean" ? v.sql : sql`(${v.sql})::text`;
  }

  private condition(c: Condition, place: Place): SQL {
    switch (c.k) {
      case "and":
      case "or":
        return sql.join(c.parts.map((p) => sql`(${this.condition(p, place)})`), c.k === "and" ? sql` AND ` : sql` OR `);
      case "not":
        return sql`NOT (${this.condition(c.of, place)})`;
      case "true": {
        const v = this.value(c.of, place);
        if (v.kind !== "boolean") this.fail(c.at, `${v.name} is ${KIND_WORD[v.kind]}; compare it with something.`);
        return v.sql;
      }
      case "is": {
        const v = this.value(c.of, place);
        if (c.value === null) return c.not ? sql`${v.sql} IS NOT NULL` : sql`${v.sql} IS NULL`;
        if (v.kind !== "boolean") this.fail(c.at, `${v.name} is ${KIND_WORD[v.kind]}, not yes or no.`);
        const is = c.value ? sql`${v.sql} IS TRUE` : sql`${v.sql} IS FALSE`;
        return c.not ? sql`NOT (${is})` : is;
      }
      case "like": {
        const v = this.value(c.of, place);
        if (v.kind !== "text") this.fail(c.at, `like takes text; ${v.name} is ${KIND_WORD[v.kind]}.${v.kind === "date" || v.kind === "datetime" ? " Compare it with a date: >= '2026-12-01'." : ""}`);
        return sql`${v.sql} ${c.not ? sql`NOT ` : sql``}${c.anyCase ? sql`ILIKE` : sql`LIKE`} ${c.pattern}::text`;
      }
      case "compare": {
        if (isConstant(c.left) && isConstant(c.right)) this.fail(c.at, "one side of a comparison is a field.");
        if (isConstant(c.right)) return this.compare(this.value(c.left, place), c.op, c.right);
        const right = this.value(c.right, place);
        if (isConstant(c.left)) return this.compare(right, FLIPPED[c.op], c.left);
        const left = this.value(c.left, place);
        if (left.kind !== right.kind && !(isNumber(left.kind) && isNumber(right.kind))) {
          this.fail(c.at, `${left.name} is ${KIND_WORD[left.kind]} and ${right.name} is ${KIND_WORD[right.kind]}.${[left, right].some((v) => v.kind === "datetime") ? " day(...) makes a time a date." : ""}`);
        }
        return sql`${left.sql} ${OPERATORS[c.op]} ${right.sql}`;
      }
      case "between": {
        if (!isConstant(c.low) || !isConstant(c.high)) this.fail(c.at, "between takes two fixed values.");
        const v = this.value(c.of, place);
        const both = sql`(${this.compare(v, ">=", c.low)}) AND (${this.compare(v, "<=", c.high)})`;
        return c.not ? sql`NOT (${both})` : both;
      }
      case "in": {
        const v = this.value(c.of, place);
        const values = c.values.map((x) => (isConstant(x) ? x : this.fail(x.at, "in (...) takes fixed values.")));
        // One list, which Postgres can look up; a day of times is a range each.
        const list = v.kind === "datetime" ? sql.join(values.map((x) => sql`(${this.compare(v, "=", x)})`), sql` OR `) : sql`${v.sql} IN (${sql.join(values.map((x) => this.bound(v, x)), sql`, `)})`;
        return c.not ? sql`NOT (${list})` : list;
      }
      case "exists": {
        if (place.groups) this.fail(c.at, "exists goes in where, before the rows are grouped.");
        const src = this.open(c.source, place.scope);
        const around: Src[] = [];
        for (let s: Scope | null = place.scope; s; s = s.outer) around.push(...s.sources);
        this.link(c.where, src, around, `exists over ${c.source.app}.${c.source.type}`);
        this.hides(src, "exists does not see them.");
        const inner = this.condition(c.where!, { scope: { sources: [src], outer: place.scope }, aggregates: false, groups: null });
        return sql`EXISTS (SELECT 1 FROM ${this.from(src)} WHERE ${inner})`;
      }
    }
  }

  private compare(v: Value, op: Comparison, c: Constant): SQL {
    if (c.k === "null") this.fail(c.at, `nothing equals null; write ${v.name} is ${op === "<>" ? "not " : ""}null.`);
    if (v.kind !== "datetime") {
      const same = op === "=" || op === "<>";
      if (v.kind === "boolean" && !same) this.fail(c.at, `${v.name} is yes or no; it has no order.`);
      return sql`${v.sql} ${OPERATORS[op]} ${this.bound(v, c, same)}`;
    }
    const m = this.moment(v, c);
    if ("instant" in m) return sql`${v.sql} ${OPERATORS[op]} ${this.at(m.instant, m.fraction)}`;
    const starts = this.at(midnight(this.clock.zone, m.day));
    const ends = this.at(midnight(this.clock.zone, addDays(m.day, 1)));
    switch (op) {
      case "<":
        return sql`${v.sql} < ${starts}`;
      case ">=":
        return sql`${v.sql} >= ${starts}`;
      case "<=":
        return sql`${v.sql} < ${ends}`;
      case ">":
        return sql`${v.sql} >= ${ends}`;
      case "=":
        return sql`(${v.sql} >= ${starts} AND ${v.sql} < ${ends})`;
      case "<>":
        return sql`NOT (${v.sql} >= ${starts} AND ${v.sql} < ${ends})`;
    }
  }

  /** A fixed value as a parameter of the field's own kind. `same`: it is looked for as it is, not as an end of a range. */
  private bound(v: Value, c: Constant, same = true): SQL {
    const wrong = (hint = ""): never => this.fail(c.at, `${v.name} is ${KIND_WORD[v.kind]}${hint}`);
    if (c.k === "null") return this.fail(c.at, `nothing equals null; write ${v.name} is null.`);
    switch (v.kind) {
      case "text":
        if (c.k === "me") return sql`${this.clock.me}::text`;
        if (c.k !== "text") return wrong(": put the value in single quotes.");
        this.known(v, c);
        return sql`${c.value}::text`;
      case "number":
      case "money":
        if (c.k !== "number") return wrong(": write it without quotes.");
        return sql`${c.value}::numeric`;
      case "boolean":
        if (c.k !== "boolean") return wrong(": write true or false.");
        return c.value ? sql`TRUE` : sql`FALSE`;
      default: {
        const m = this.moment(v, c);
        const day = "day" in m ? m.day : isoDay(zoneWallClock(this.clock.zone, m.instant));
        const first = isoDay(startOf(v.unit ?? "day", dayMs(day)!, this.clock.weekStart));
        if (same && first !== day) this.fail(c.at, `${v.unit}(...) is the first day of its ${v.unit}, so it is never '${day}'. Write '${first}'.`);
        return sql`${day}::date`;
      }
    }
  }

  /** A value the field never holds is a mistake to say now, not an empty answer. */
  private known(v: Value, c: Extract<Literal, { k: "text" }>): void {
    const values = v.field?.values;
    if (!values?.length || values.some((x) => x.value === c.value)) return;
    const said = c.value.trim().toLowerCase();
    const meant = values.filter((x) => x.value.toLowerCase() === said || x.label?.toLowerCase() === said).map((x) => x.value);
    // A list of a thousand wrong values is one mistake.
    if (v.field!.open && ++this.unknown > UNKNOWN_SHOWN) return;
    const near = meant.length ? meant : nearest(c.value, values.map((x) => x.value));
    const shown = near.length ? `Nearest: ${near.map((n) => `'${n}'`).join(", ")}.` : values.length <= 20 ? `It is one of ${values.map((x) => `'${x.value}'`).join(", ")}.` : "";
    const words = `${v.field!.name} is never '${c.value.slice(0, 60)}'. ${shown}`.trim();
    if (!v.field!.open) this.fail(c.at, words);
    this.notes.add(`${v.field!.name} '${c.value.slice(0, 60)}' is not on the list of values people choose from. ${shown}`.trim());
  }

  private at = (instant: number, fraction?: string): SQL => {
    const said = new Date(instant).toISOString();
    return sql`${fraction ? said.replace(/\.\d+Z$/, `.${fraction}Z`) : said}::timestamptz`;
  };

  private moment(v: Value, c: Constant): Day | Instant {
    if (c.k === "moment") return this.shifted(c);
    const asked = v.kind === "date" ? "write '2026-12-31', today(), days_ago(7) or month_start()." : "write '2026-12-31', '2026-12-31 14:00', today(), days_ago(7), month_start() or now().";
    if (c.k !== "text") return this.fail(c.at, `${v.name} is ${KIND_WORD[v.kind]}: ${asked}`);
    const said = c.value.trim();
    if (dayMs(said) !== null) return { day: said };
    const m = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,6})\d*)?)?\s*(Z|[+-](?:0\d|1[0-4])(?::?[0-5]\d)?)?$/i.exec(said);
    const day = m ? dayMs(m[1]!) : null;
    if (!m || day === null || v.kind === "date") return this.fail(c.at, `'${said.slice(0, 40)}' is not a day${v.kind === "date" ? "" : " or a time"}: ${asked}`);
    const wall = day + (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) * 1000;
    const fraction = m[5];
    if (!m[6]) return { instant: zoneWallToUtc(this.clock.zone, wall), fraction };
    const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(m[6]);
    return { fraction, instant: offset ? wall - (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0)) * 60_000 : wall };
  }

  private shifted(c: MomentRef): Day | Instant {
    const wall = zoneWallClock(this.clock.zone, this.clock.now.getTime());
    if (c.from === "now") {
      let at = wall;
      let hours = 0;
      for (const s of c.shifts) {
        if (s.unit === "hour") hours += s.n;
        else at = s.unit === "month" ? addMonths(at, s.n) : at + s.n * (s.unit === "week" ? 7 : 1) * DAY_MS;
      }
      const start = at === wall ? this.clock.now.getTime() : zoneWallToUtc(this.clock.zone, at);
      return { instant: this.inReach(c, start + hours * 3_600_000) };
    }
    let day = Math.floor(wall / DAY_MS) * DAY_MS;
    day = startOf(c.from, day, this.clock.weekStart);
    for (const s of [{ n: c.offset, unit: c.from }, ...c.shifts]) {
      if (s.unit === "hour") this.fail(c.at, "hours go with now(): now() - interval '2 hours'.");
      day = this.inReach(c, s.unit === "month" ? addMonths(day, s.n) : day + s.n * (s.unit === "week" ? 7 : 1) * DAY_MS);
    }
    return { day: isoDay(day) };
  }
  private inReach(c: MomentRef, at: number): number {
    return Math.abs(at - this.clock.now.getTime()) < 200 * 366 * DAY_MS && dayMs(isoDay(at)) !== null ? at : this.fail(c.at, "that is too far away.");
  }
}

export const compileQuery = (query: Query, types: ReadonlyMap<string, LoadedType>, clock: QueryClock): CompiledQuery => new Compiler(query, types, clock).compile();
