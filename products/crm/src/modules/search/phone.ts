import { sql, type Column, type SQL } from "drizzle-orm";

/**
 * Searching by the number somebody rang from.
 *
 * A missed call names a number and nothing else, so the number is what gets
 * pasted into a search box to find out who it was. That worked in the command
 * palette and nowhere else: the Leads list — the one a callback actually
 * starts from — searched name, email and company, so pasting a number there
 * returned an empty list, which reads as "not in the CRM" rather than "this
 * box does not look at numbers".
 *
 * The rules live here rather than at the five call sites so they cannot drift
 * apart again.
 */

/** Long enough to be a person rather than a coincidence. */
const SUBSCRIBER_FLOOR = 7;

/**
 * The digits of a query that is nothing but a phone number, else null.
 *
 * Only a query that is *entirely* a number is read as one — "acme 2" must not
 * turn into every number containing a 2. Four digits is the floor: below it a
 * fragment matches most of the book, which is the same as not filtering.
 */
export function phoneQuery(raw: string): string | null {
  const phrase = raw.trim();
  if (!phrase || !/^[\d\s()+.\-]+$/.test(phrase)) return null;
  const digits = phrase.replace(/\D/g, "");
  return digits.length >= 4 ? digits : null;
}

const like = (value: string) => `%${value.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * A stored number reduced to the part both sides of a call agree on: its
 * digits, with the trunk zero dropped.
 */
const core = (column: Column) =>
  sql`regexp_replace(regexp_replace(coalesce(${column}, ''), '\\D', '', 'g'), '^0+', '')`;

/**
 * A number as typed against the numbers a record stores, whatever spacing,
 * trunk zero or country code either side used.
 *
 * **The two sides of a callback rarely agree on the country code.** A missed
 * call hands you `+442079460018`; the person who owns that line writes
 * `020 7946 0018`; neither string contains the other, because one carries `44`
 * where the other carries a trunk `0`.
 *
 * What they do share is the subscriber number at the end, so both sides are
 * stripped to their digits without the trunk zero and matched when **one ends
 * with the other**. That is symmetric — it works whichever side wrote the
 * country code — and it is anchored, which a fixed-length tail is not:
 * matching the last nine digits unanchored returns `+1 215 555 1234` for a
 * search of `+1 415 555 1234`, and a wrong-person callback is the exact thing
 * this is meant to prevent. A fixed tail is also wrong wherever the national
 * number is shorter than the tail — a UAE landline has eight significant
 * digits, so nine of them reach back into the country code and match nothing.
 *
 * Below `SUBSCRIBER_FLOOR` a query is a fragment rather than a number, and
 * stays the substring search the palette has always done.
 *
 * `normalized` is the E.164 column where a table has one (contacts do);
 * companies have none, which is why the rule cannot lean on it.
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
