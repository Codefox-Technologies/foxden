import { sql } from "drizzle-orm";
import { byContacts, personOf } from "@/lib/compliance/people/kit";
import type { DbOrTx } from "@/lib/db/client";
import type { PersonSubject } from "@/lib/compliance/types";
import { recordAdsNo } from "./permission";
import { LIMITS } from "./platforms/limits";

async function platformsSent(dbx: DbOrTx, s: PersonSubject): Promise<string[]> {
  const rows = (await dbx.execute(sql`SELECT DISTINCT a.platform FROM ad_audience_people p JOIN ad_accounts a ON a.id = p.account_id WHERE ${byContacts(sql`p.contact_id`, s)} AND p.sent_at IS NOT NULL`)) as unknown as Array<{ platform: keyof typeof LIMITS }>;
  return rows.map((r) => LIMITS[r.platform]?.label ?? String(r.platform));
}

/** Ads keep a sign-up's answer still waiting, too. What left: each platform's list. */
export const paidPerson = personOf(
  "Their answer to ads and its history, ad click ids, and the ad audiences they are in",
  [
    {
      kind: "ads_answer",
      from: (s) => sql`FROM ad_permissions p WHERE ${byContacts(sql`p.contact_id`, s)}`,
      at: sql`p.since`,
      select: sql`p.answer, p.named AS platforms_named`,
      order: sql`p.contact_id`,
    },
    {
      kind: "ads_answer_change",
      from: (s) => sql`FROM ad_permission_events e WHERE ${byContacts(sql`e.contact_id`, s)}`,
      at: sql`e.at`,
      select: sql`e.answer, e.source, e.named AS platforms_named, e.evidence, e.by_tool`,
      order: sql`e.seq`,
    },
    {
      kind: "ad_click",
      from: (s) => sql`FROM ad_clicks c WHERE ${byContacts(sql`c.contact_id`, s)}`,
      at: sql`c.seen_at`,
      select: sql`c.kind AS click_kind, c.value AS click_id, c.source`,
      order: sql`c.id`,
    },
    {
      kind: "ad_audience",
      from: (s) => sql`FROM ad_audience_people p JOIN ad_audiences au ON au.id = p.audience_id LEFT JOIN ad_accounts a ON a.id = p.account_id WHERE ${byContacts(sql`p.contact_id`, s)}`,
      at: sql`p.sent_at`,
      select: sql`au.name AS audience, a.platform, p.removing, p.removing_since`,
      order: sql`p.audience_id, p.member_key`,
    },
    {
      kind: "ads_answer_waiting",
      from: (s) => sql`FROM ad_signup_waits w WHERE ${byContacts(sql`w.contact_id`, s)}`,
      at: sql`w.created_at`,
      select: sql`w.answer, w.named AS platforms_named, w.evidence, w.click_source`,
      order: sql`w.signup_id`,
    },
    {
      kind: "ad_audience_held",
      from: (s) => sql`FROM ad_audience_held h JOIN ad_audiences au ON au.id = h.audience_id WHERE ${byContacts(sql`h.contact_id`, s)}`,
      at: sql`h.held_at`,
      select: sql`au.name AS audience, h.let_in_at`,
      order: sql`h.audience_id`,
    },
  ],
  {
    stops: [
      {
        key: "ads",
        label: "No to ads",
        done: "their no to ads is recorded",
        applies: async (_dbx, s) => s.contactIds.length > 0,
        // A no is never held, through a tool or not.
        async run(db, by, s, opts) {
          for (const id of s.contactIds) {
            const r = await recordAdsNo(db, by, { contactId: id, note: "A person's request, on Compliance" }, opts.via);
            if ("error" in r) return r;
          }
        },
      },
    ],
    async outside(dbx, s) {
      const sent = await platformsSent(dbx, s);
      if (!sent.length) return [];
      // An audience a person paused runs no removals until resumed (`syncDestination`; one the ten-times guard paused
      // still does): named, so nobody waits on it.
      const paused = (await dbx.execute(sql`SELECT DISTINCT au.name FROM ad_audience_people p JOIN ad_audiences au ON au.id = p.audience_id WHERE ${byContacts(sql`p.contact_id`, s)} AND p.sent_at IS NOT NULL AND au.state = 'paused' AND au.guarded_at IS NULL ORDER BY au.name`)) as unknown as Array<{ name: string }>;
      return [
        `${sent.join(" and ")} ${sent.length === 1 ? "list" : "lists"}: an erase queues their removal, sent at the next removal run. Each platform keeps its own records under its terms.`,
        ...(paused.length ? [`Paused, so sending no removal until resumed: ${paused.map((p) => p.name).join(", ")}.`] : []),
      ];
    },
  },
);
