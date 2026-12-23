/** A product's queries as the tool core serves them, over a connection that can only read. */
import type { SQL } from "drizzle-orm";
import { compileQuery, type LoadedType } from "./compile.ts";
import type { FieldKind, QueryAnswer, QueryClock, QueryEngine } from "./contract.ts";
import { errorAt, QueryError, typesOf, type Query } from "./parse.ts";
import type { RecordType } from "./record-type.ts";
import { createTurns } from "./turns.ts";
import { UNTRUSTED_CONTENT_NOTE } from "../mcp/tool-kit.ts";

/** One answer's rows, as JSON. */
const ANSWER_MAX_BYTES = 2_000_000;

export interface QueryEngineOptions<Ctx> {
  types: readonly RecordType<Ctx>[];
  clock(ctx: Ctx): QueryClock | Promise<QueryClock>;
  /**
   * Runs on a connection that refuses a write and stops a statement after some seconds, from a small pool of its
   * own: screens never wait for a query.
   */
  execute(statement: SQL): Promise<ReadonlyArray<Record<string, unknown>>>;
}

/** The driver's error code, through drizzle's wrapping. */
function codeOf(error: unknown): string | null {
  for (let e = error; e && typeof e === "object"; e = (e as { cause?: unknown }).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return null;
}

/** A value as JSON carries it. A whole number too large to be exact stays text, and a time loses the zeros of its fraction. */
function plain(value: unknown, kind: FieldKind): unknown {
  if (value === null || value === undefined) return null;
  if (kind === "datetime") return String(value).replace(/\.?0+Z$/, "Z");
  if (kind !== "number" && kind !== "money") return value;
  const n = Number(value);
  return Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)) ? n : String(value);
}

export function createQueryEngine<Ctx>(options: QueryEngineOptions<Ctx>): QueryEngine<Ctx> {
  const turn = createTurns();
  const find = (name: string) => options.types.find((t) => t.name === name);
  return {
    types: options.types.map(({ name, rowIs, tools }) => ({ name, rowIs, tools })),

    async describe(ctx, name) {
      const type = find(name);
      if (!type) return null;
      return {
        name,
        rowIs: type.rowIs,
        ...(type.leavesOut ? { leavesOut: type.leavesOut } : {}),
        fields: (await type.fields(ctx)).map(({ sql: _sql, ...field }) => field),
        links: [...type.links],
        linkedFrom: options.types.flatMap((t) => t.links.filter((l) => l.to === name).map((l) => ({ type: t.name, field: l.field }))),
        example: type.example,
      };
    },

    async run(ctx, query: Query): Promise<QueryAnswer> {
      const loaded = new Map<string, LoadedType>();
      for (const name of typesOf(query)) {
        const type = find(name);
        if (!type) throw errorAt(query.text, query.sources.find((s) => s.type === name)!.at, `there is no record type ${name.slice(0, 40)} here.`);
        loaded.set(name, { type, fields: await type.fields(ctx), visible: await type.visible(ctx) });
      }
      const clock = await options.clock(ctx);
      const compiled = compileQuery(query, loaded, clock);
      let found: ReadonlyArray<Record<string, unknown>>;
      try {
        found = await turn(clock.me, () => options.execute(compiled.statement));
      } catch (error) {
        if (error instanceof QueryError) throw error;
        const code = codeOf(error);
        if (code === "57014") throw new QueryError("The query took too long and was stopped. Narrow it: a date range, fewer record types, or fewer fields.", "slow");
        // The driver's own message holds the parameters, which are the person's words: they are not for a log.
        throw new Error(`a query failed in the database (${code ?? "no code"})`);
      }

      const { columns, take, clip } = compiled;
      const notes = compiled.notes.map((n) => (n === "authored" ? UNTRUSTED_CONTENT_NOTE : n));
      const cut = new Set<string>();
      const rows: unknown[][] = [];
      let bytes = 0;
      let more: QueryAnswer["more"] = found.length > take ? (query.limit === null || query.limit > take ? "rows" : "limit") : null;
      for (const row of found.slice(0, take)) {
        const values = columns.map((c, i) => {
          const value = plain(row[`o${i}`], c.kind);
          if (c.kind !== "text" || typeof value !== "string" || value.length <= clip) return value;
          cut.add(c.name);
          return `${value.slice(0, clip).toWellFormed()}…`;
        });
        bytes += Buffer.byteLength(JSON.stringify(values), "utf8");
        if (bytes > ANSWER_MAX_BYTES) {
          more = "size";
          break;
        }
        rows.push(values);
      }
      if (cut.size) notes.push(`${[...cut].join(", ")}: cut at ${clip.toLocaleString("en-US")} characters where longer.`);
      return { columns: columns.map((c) => c.name), rows, more, notes };
    },
  };
}
