import { sql } from "drizzle-orm";
import { byContacts, personOf } from "@/lib/compliance/people/kit";
import { stopContactVisits } from "./people";

export const revenuePerson = personOf("Remembered browsers, visits and pages, touches, meetings booked, and their no", [
  {
    kind: "browser",
    from: (s) => sql`FROM site_visitors b WHERE ${byContacts(sql`b.contact_id`, s)}`,
    at: sql`b.first_seen_at`,
    select: sql`b.cookie_domain AS site, b.last_seen_at, b.joined_at, b.joined_how, b.said_yes_at, b.yes_region`,
    order: sql`b.id`,
  },
  {
    kind: "visit",
    from: (s) => sql`FROM site_visits v WHERE ${byContacts(sql`v.contact_id`, s)}`,
    at: sql`v.started_at`,
    select: sql`v.landing_host, v.landing_path, v.referrer_host, v.source, v.medium, v.campaign, v.pages, v.paths, v.click_kind`,
    order: sql`v.id`,
  },
  {
    kind: "touch",
    from: (s) => sql`FROM touches t WHERE ${byContacts(sql`t.contact_id`, s)}`,
    at: sql`t.at`,
    select: sql`t.kind AS touch, t.source, t.medium, t.campaign, t.referrer_host, t.object_kind`,
    order: sql`t.id`,
  },
  {
    kind: "booking",
    from: (s) => sql`FROM link_bookings k WHERE ${byContacts(sql`k.contact_id`, s)}`,
    at: sql`k.booked_at`,
    select: sql`k.source_kind, k.state, k.starts_at, k.cancelled_by`,
    order: sql`k.meeting_id`,
  },
  {
    kind: "objection",
    from: (s) => sql`FROM visit_objections o WHERE ${byContacts(sql`o.contact_id`, s)}`,
    at: sql`o.at`,
    select: sql`o.how`,
    order: sql`o.contact_id`,
  },
], {
  stops: [
    {
      key: "visits",
      label: "Stop connecting visits",
      done: "their visits are no longer connected to them",
      applies: async (_dbx, s) => s.contactIds.length > 0,
      async run(db, by, s) {
        for (const id of s.contactIds) {
          const r = await stopContactVisits(db, by, id, "manager");
          if ("error" in r) return r;
        }
      },
    },
  ],
});
