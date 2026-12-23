/**
 * Statements are written with `?` per value and run by what the product holds: a postgres.js `sql` as is, or a
 * Drizzle db wrapped with `drizzleRunner`. Never import drizzle-orm here: a product without it takes the inbox
 * too.
 */

export type InboxRunner = (text: string, values: unknown[]) => Promise<Array<Record<string, unknown>>>;

/** A postgres.js `sql` (or transaction), or a runner built by `drizzleRunner`. */
/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- postgres.js types its values as its own ParameterOrJSON; any keeps the driver out of this file. */
export type InboxConn = InboxRunner | { unsafe: (text: string, values?: any[]) => PromiseLike<unknown> };

/** `?` placeholders as Postgres' `$1..$n`, in order. The inbox's statements carry no other `?`. */
export function numbered(text: string): string {
  let n = 0;
  return text.replace(/\?/g, () => `$${++n}`);
}

export function toRunner(conn: InboxConn): InboxRunner {
  // A postgres.js `sql` is itself a function (a tagged template), so it is told apart by its `unsafe`.
  if (conn && typeof (conn as { unsafe?: unknown }).unsafe === "function") {
    const pg = conn as { unsafe: (text: string, values?: unknown[]) => PromiseLike<unknown> };
    return async (text, values) => [...((await pg.unsafe(numbered(text), values as never[])) as Iterable<Record<string, unknown>>)];
  }
  if (typeof conn === "function") return conn as InboxRunner;
  throw new Error("inbox: pass a postgres.js sql, or wrap a Drizzle db with drizzleRunner");
}
