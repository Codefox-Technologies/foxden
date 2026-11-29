import { sql, type SQL } from "drizzle-orm";
import { contacts } from "@/db/schema";

/**
 * A contact whose first and last name together contain the pattern, so the whole name a person types
 * ("Jane Smith") finds them; each name column alone matched only one word of it. A part of either name
 * still matches, since it is part of the whole.
 */
export function contactNameLike(pattern: string): SQL {
  return sql`(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')) ilike ${pattern}`;
}
