import { sql, type SQL } from "drizzle-orm";
import { contacts } from "@/db/schema";

/**
 * Matches first and last name together, so a whole typed name ("Jane Smith") finds the contact; each
 * column alone matches only one word of it.
 */
export function contactNameLike(pattern: string): SQL {
  return sql`(coalesce(${contacts.firstName}, '') || ' ' || coalesce(${contacts.lastName}, '')) ilike ${pattern}`;
}
