import { sql, type Column, type SQL } from "drizzle-orm";

/** The one rule for searching by a phone number, so every search box answers a pasted number the same way. */

/** Long enough to be a person rather than a coincidence. */
const SUBSCRIBER_FLOOR = 7;

/**
 * Null unless the query is entirely a number: "acme 2" must not turn into every number containing a 2.
 * Below four digits a fragment matches most of the book.
 */
export function phoneQuery(raw: string): string | null {
  const phrase = raw.trim();
  if (!phrase || !/^[\d\s()+.\-]+$/.test(phrase)) return null;
  const digits = phrase.replace(/\D/g, "");
  return digits.length >= 4 ? digits : null;
}

const like = (value: string) => `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** A stored number's digits, with the trunk zero dropped. */
const core = (column: Column) =>
  sql`regexp_replace(regexp_replace(coalesce(${column}, ''), '\\D', '', 'g'), '^0+', '')`;

/**
 * A missed call gives `+442079460018` where a person writes `020 7946 0018`: neither contains the other.
 * So both sides are stripped to digits without the trunk zero and match when one ends with the other. A
 * fixed-length tail is wrong: nine unanchored digits return `+1 215 555 1234` for `+1 415 555 1234`, and
 * reach into the country code of a UAE landline, which has eight. Below `SUBSCRIBER_FLOOR` a query is a
 * fragment and stays a substring search. `normalized` is the E.164 column where a table has one; companies
 * have none.
 */
export function phoneMatches(digits: string, columns: Column[], normalized?: Column): SQL[] {
  const all = normalized ? [...columns, normalized] : columns;
  const typed = digits.replace(/^0+/, "") || digits;

  if (typed.length < SUBSCRIBER_FLOOR) {
    return all.map((column) => sql`${core(column)} like ${like(typed)}`);
  }

  return all.map(
    (column) => sql`(
      length(${core(column)}) >= ${SUBSCRIBER_FLOOR}
      and (${core(column)} like ${`%${typed}`} or ${typed} like '%' || ${core(column)})
    )`,
  );
}
