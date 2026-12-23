import { sql } from "drizzle-orm";
import { byContacts, personOf } from "@/lib/compliance/people/kit";

export const languagesPerson = personOf("The language a person's emails are written in", [
  {
    kind: "contact_language",
    from: (s) => sql`FROM contacts c WHERE ${byContacts(sql`c.id`, s)} AND c.language IS NOT NULL`,
    at: sql`c.updated_at`,
    select: sql`c.email, c.language`,
    order: sql`c.id`,
  },
]);
