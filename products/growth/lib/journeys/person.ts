import { sql } from "drizzle-orm";
import { byContacts, countOf, personOf } from "@/lib/compliance/people/kit";
import { postedTo } from "@/lib/compliance/people/outside";

export const journeysPerson = personOf(
  "Journeys entered, the step reached and how each ended, and tasks made about them",
  [
    {
      kind: "journey",
      from: (s) => sql`FROM journey_enrolments j JOIN journeys jn ON jn.id = j.journey_id WHERE ${byContacts(sql`j.contact_id`, s)}`,
      at: sql`j.entered_at`,
      select: sql`jn.name AS journey, j.state, j.step_at, j.ended_at, j.exit_reason, j.goal_met_at`,
      order: sql`j.id`,
    },
    {
      kind: "fennec_task",
      from: (s) => sql`FROM journey_fennec_tasks t JOIN journeys jn ON jn.id = t.journey_id WHERE ${byContacts(sql`t.contact_id`, s)}`,
      at: sql`t.queued_at`,
      select: sql`jn.name AS journey, t.title, t.body, t.state, t.sent_at`,
      order: sql`t.id`,
    },
  ],
  {
    async outside(dbx, s) {
      const tasks = await countOf(dbx, sql`FROM journey_fennec_tasks t WHERE ${byContacts(sql`t.contact_id`, s)} AND t.state = 'sent'`);
      return [
        ...(await postedTo(dbx, byContacts(sql`p.contact_id`, s), (n) => `${n === 1 ? "1 post" : `${n} posts`} from a journey's webhook step, with their details, went to`)),
        ...(tasks ? [`${tasks === 1 ? "1 task" : `${tasks} tasks`} about them went to Fennec from a journey: delete ${tasks === 1 ? "it" : "them"} in Fennec.`] : []),
      ];
    },
  },
);
