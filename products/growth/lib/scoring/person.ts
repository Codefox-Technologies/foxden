import { sql } from "drizzle-orm";
import { byContacts, personOf } from "@/lib/compliance/people/kit";
import { stopScoring } from "./people";

export const scoringPerson = personOf(
  "Points, scores and their no to being scored",
  [
    {
      kind: "points",
      from: (s) => sql`FROM point_awards a WHERE ${byContacts(sql`a.contact_id`, s)}`,
      at: sql`a.at`,
      select: sql`a.points, a.every, a.model_version`,
      order: sql`a.id::text`,
    },
    {
      kind: "score",
      from: (s) => sql`FROM contact_scores c WHERE ${byContacts(sql`c.contact_id`, s)}`,
      at: sql`c.changed_at`,
      select: sql`c.score_key, c.value, c.band, c.model_version`,
      order: sql`c.contact_id || c.score_key`,
    },
    {
      kind: "objection",
      from: (s) => sql`FROM score_objections o WHERE ${byContacts(sql`o.contact_id`, s)}`,
      at: sql`o.at`,
      select: sql`o.how`,
      order: sql`o.contact_id`,
    },
  ],
  {
    stops: [
      {
        key: "scoring",
        label: "Stop scoring",
        done: "they are no longer scored",
        applies: async (_dbx, s) => s.contactIds.length > 0,
        async run(db, by, s) {
          for (const id of s.contactIds) {
            const r = await stopScoring(db, by, id, "manager");
            if ("error" in r) return r;
          }
        },
      },
    ],
  },
);
