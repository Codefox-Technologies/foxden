import { asc, desc, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { decodeCursor, encodeCursor, type CursorPosition } from "@codefox/shared/list/cursor";

/**
 * Paging for the console's logs (product owner: no list that scrolls forever). A log is newest first
 * and somebody is always adding to it, so a page is a position in it (`@codefox/shared/list/cursor`), never an
 * offset: an offset repeats a row every time a new one arrives.
 *
 * `?before=` is the page of older rows after a position, `?after=` the page of newer rows before one. The position
 * is the row's time to the microsecond, as text, with its id: a `Date` keeps milliseconds only, and rows written in
 * one transaction share a time, so a millisecond cursor would skip or repeat the rows beside it.
 */
export const PAGE_SIZE = 20;

export type PageAt = { before?: CursorPosition; after?: CursorPosition };

export interface Page<T> {
  rows: T[];
  /** The cursor for `?after=`: the page of newer rows. Null on the newest page. */
  newer: string | null;
  /** The cursor for `?before=`: the page of older rows. Null on the oldest page. */
  older: string | null;
}

/** Where a request is in the log. A cursor that does not decode is the newest page, not an error page. */
export function pageAt(params: { before?: string | string[]; after?: string | string[] }): PageAt {
  const read = (value: string | string[] | undefined) => {
    const position = decodeCursor(typeof value === "string" ? value : null);
    return position && position !== "invalid" && position.k ? position : undefined;
  };
  const after = read(params.after);
  if (after) return { after };
  const before = read(params.before);
  return before ? { before } : {};
}

/** A row's place in the log, selected beside it as `cursorKey`. */
export function cursorKey(column: AnyPgColumn): SQL<string> {
  return sql<string>`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export interface KeysetWindow {
  /** The page's own condition, to `and` with the list's filters. Undefined on the newest page. */
  where: SQL | undefined;
  orderBy: SQL[];
  limit: number;
}

function windowFor(column: AnyPgColumn, id: AnyPgColumn, at: PageAt, size: number): KeysetWindow {
  return {
    where: at.after
      ? sql`(${column}, ${id}) > (${at.after.k}::timestamptz, ${at.after.id})`
      : at.before
        ? sql`(${column}, ${id}) < (${at.before.k}::timestamptz, ${at.before.id})`
        : undefined,
    orderBy: at.after ? [asc(column), asc(id)] : [desc(column), desc(id)],
    // One more than the page, to know whether another page follows.
    limit: size + 1,
  };
}

/** The rows a query returned for one window, as a page, newest first. Pure: `keysetPage` is this plus the query. */
export function finishPage<T extends { id: string; cursorKey: string }>(fetched: T[], at: PageAt, size = PAGE_SIZE): Page<T> {
  const more = fetched.length > size;
  const rows = fetched.slice(0, size);
  if (at.after) rows.reverse();
  const cursor = (row: T | undefined) => (row ? encodeCursor({ k: row.cursorKey, id: row.id }) : null);
  return {
    rows,
    // Newer rows exist when we came here from them (`before`), or the query for newer rows found one to spare.
    newer: at.after ? (more ? cursor(rows[0]) : null) : at.before ? cursor(rows[0]) : null,
    older: at.after ? cursor(rows.at(-1)) : more ? cursor(rows.at(-1)) : null,
  };
}

/**
 * One page of a log ordered by `column` then `id`. `run` is the list's own query, given the window to apply.
 * A step back towards the newest rows that does not fill a page is the newest page itself, so a page is never
 * half empty because of where the person happened to be.
 */
export async function keysetPage<T extends { id: string; cursorKey: string }>(
  order: { column: AnyPgColumn; id: AnyPgColumn; at: PageAt; size?: number },
  run: (window: KeysetWindow) => Promise<T[]>,
): Promise<Page<T>> {
  const size = order.size ?? PAGE_SIZE;
  const fetched = await run(windowFor(order.column, order.id, order.at, size));
  if (order.at.after && fetched.length <= size) return finishPage(await run(windowFor(order.column, order.id, {}, size)), {}, size);
  return finishPage(fetched, order.at, size);
}
