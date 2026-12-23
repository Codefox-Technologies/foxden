import { sql } from "drizzle-orm";
import { byContacts, personOf } from "@/lib/compliance/people/kit";

export const guidesPerson = personOf("Guides they asked for", [
  {
    kind: "guide_request",
    from: (s) => sql`FROM guide_requests r JOIN guides g ON g.id = r.guide_id WHERE ${byContacts(sql`r.contact_id`, s)}`,
    at: sql`r.created_at`,
    select: sql`g.name AS guide, r.state, r.answers, r.downloads, r.last_download_at`,
    order: sql`r.id`,
  },
]);
