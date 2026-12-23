import { sql } from "drizzle-orm";
import type { ColumnDef } from "../datasets";

/**
 * A person is named only through their contact row (alias `c`), read at the moment of the question: an erased
 * person's rows keep only counts, never a name.
 */
export const PERSON_COLUMNS: readonly ColumnDef[] = [
  { id: "email", label: "Email address", type: "text", expr: sql`c.email`, person: true },
  { id: "name", label: "Name", type: "text", expr: sql`nullif(trim(coalesce(c.first_name, '') || ' ' || coalesce(c.last_name, '')), '')`, person: true },
];

export const NUMBER = ["sum", "avg", "min", "max"] as const;
