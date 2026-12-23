/**
 * What a product publishes to queries. The compiler cannot check these rules:
 * - `visible` is the condition the screen's list and list tool use, called and not copied. It has no default, and
 * goes innermost, so a count, a join and an `exists` see only the rows this person sees.
 * - A column not listed is refused everywhere, in `where` and `order by` too, so nobody can guess at a value by
 * filtering. What a tool refuses a person is not a field.
 * - A field's `sql` cannot fail on data: Postgres may run a filter before the access condition, so a cast that
 * throws would tell of a row its reader may not see. Guard it (`CASE WHEN pg_input_is_valid(...)`).
 */
import type { SQL } from "drizzle-orm";
import type { PublishedField, QueryLink } from "./contract.ts";

export interface QueryField extends PublishedField {
  /** An expression over the type's `from`, never built from input. */
  sql: SQL;
}

export interface RecordType<Ctx> {
  /** One lower-case word: `deal`, for `fennec.deal` and `query.deal`. */
  name: string;
  /** What one row is, in a few words: "One opportunity". */
  rowIs: string;
  /** What `base` leaves out, in words. */
  leavesOut?: string;
  /** The tools that already show these rows and this text, by name: an owner who switches one off closes the type too. */
  tools: readonly string[];
  from: SQL;
  /** Rows nobody gets here: archived, dismissed, test. */
  base?: SQL;
  visible(ctx: Ctx): SQL | Promise<SQL>;
  /** The fields as this instance has them. One is called `id` and is unique. */
  fields(ctx: Ctx): QueryField[] | Promise<QueryField[]>;
  links: readonly QueryLink[];
  /** One query that works as it stands. */
  example: string;
}
