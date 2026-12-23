import { sql } from "drizzle-orm";
import type { PersonData } from "../types";
import { addSuppression } from "@/lib/audience/suppressions";
import { byContacts, byMailbox, countOf, notLeft, personOf } from "./kit";
import { contactsOf } from "./subject";

/** What left Growth: the contact Fennec keeps, and the delivered emails the mail service logged. */
export const corePerson: PersonData = personOf(
  "Contacts, the Do not mail list, topics and consent, sign-ups, segments, imports' refused lines and emails",
  [
    {
      kind: "contact",
      from: (s) => sql`FROM contacts c WHERE ${byContacts(sql`c.id`, s)}`,
      at: sql`c.created_at`,
      select: sql`c.email, c.first_name, c.last_name, c.company, c.tags, c.attributes, c.source, c.source_detail, c.managed_by, c.updated_at, c.archived_at`,
      order: sql`c.id`,
    },
    {
      kind: "do_not_mail",
      stays: true,
      from: (s) => sql`FROM suppressions d WHERE ${byMailbox(sql`d.normalized_email`, s)}`,
      at: sql`d.created_at`,
      select: sql`d.normalized_email AS email, d.reason, d.source, d.note, d.removed_at`,
      order: sql`d.normalized_email`,
    },
    {
      kind: "topic",
      from: (s) => sql`FROM subscriptions t JOIN topics tp ON tp.id = t.topic_id WHERE ${byContacts(sql`t.contact_id`, s)}`,
      at: sql`t.since`,
      select: sql`tp.name AS topic, t.state, t.basis`,
      order: sql`t.topic_id, t.contact_id`,
    },
    {
      kind: "consent",
      from: (s) => sql`FROM consent_events e JOIN topics tp ON tp.id = e.topic_id WHERE ${byContacts(sql`e.contact_id`, s)}`,
      at: sql`e.at`,
      select: sql`tp.name AS topic, e.kind AS change, e.basis, e.source, e.evidence, e.by_tool`,
      order: sql`e.seq`,
    },
    {
      kind: "sign_up",
      from: (s) => sql`FROM form_signups f LEFT JOIN forms fm ON fm.id = f.form_id WHERE ${byContacts(sql`f.contact_id`, s)}`,
      at: sql`f.created_at`,
      select: sql`fm.name AS form, f.state, f.answers, f.evidence, f.confirmed_at, f.proven_at`,
      order: sql`f.id`,
    },
    {
      // Kept a day, then swept (`lib/forms/showing.ts`).
      kind: "form_showing",
      from: (s) => sql`FROM form_showings sh LEFT JOIN forms fm ON fm.id = sh.form_id WHERE ${byContacts(sql`sh.contact_id`, s)}`,
      at: sql`sh.created_at`,
      select: sql`fm.name AS form, sh.place, sh.host, sh.gpc, sh.expires_at`,
      order: sql`sh.id`,
    },
    {
      kind: "email",
      from: (s) => sql`FROM campaign_recipients r JOIN campaigns cp ON cp.id = r.campaign_id WHERE ${byContacts(sql`r.contact_id`, s)}`,
      at: sql`coalesce(r.sent_at, r.queued_at)`,
      select: sql`cp.name AS campaign, r.email, r.state, r.delivered_at, r.opens, r.clicks, r.first_opened_at, r.first_clicked_at, r.unsubscribed_at, r.bounced_at, r.complained_at`,
      order: sql`r.campaign_id`,
    },
    {
      kind: "segment",
      from: (s) => sql`FROM segment_members m JOIN segments sg ON sg.id = m.segment_id WHERE ${byContacts(sql`m.contact_id`, s)}`,
      at: sql`NULL::timestamptz`,
      select: sql`sg.name AS segment`,
      order: sql`m.segment_id`,
    },
    {
      // Kept whether or not a contact was ever made.
      kind: "import_problem",
      from: (s) => sql`FROM import_problems ip JOIN imports im ON im.id = ip.import_id WHERE ${byMailbox(sql`ip.normalized_email`, s)}`,
      at: sql`im.created_at`,
      select: sql`im.kind AS import_kind, ip.line, ip.reason, ip.cells`,
      order: sql`ip.import_id || ':' || ip.file_index || ':' || ip.line`,
    },
    {
      kind: "email_event",
      from: (s) => sql`FROM email_events v LEFT JOIN campaigns cp ON cp.id = v.campaign_id WHERE ${byContacts(sql`v.contact_id`, s)}`,
      at: sql`v.at`,
      select: sql`cp.name AS campaign, v.type, v.client, v.automatic`,
      order: sql`v.id`,
    },
  ],
  {
    stops: [
      {
        key: "mail",
        label: "Stop mailing",
        done: "they are on Do not mail",
        applies: async () => true,
        // Every contact found as the same mailbox too: a send matches Do not mail by the exact address.
        async run(db, by, s, opts) {
          for (const email of [...new Set([opts.email, ...(await contactsOf(db, s.contactIds)).map((c) => c.normalizedEmail)])]) {
            const r = await addSuppression(db, by, { email, note: "A person's request, on Compliance" });
            if ("error" in r) return r;
          }
        },
      },
    ],
    // An erase takes an import's refused lines by any variant of the mailbox: a contact's erase takes only its exact address,
    // and a contact Fennec manages that the erase leaves keeps those at its address.
    async erase(tx, s, left) {
      return ((await tx.execute(sql`DELETE FROM import_problems ip WHERE ${byMailbox(sql`ip.normalized_email`, s)} AND ${notLeft(left, { address: sql`ip.normalized_email` })} RETURNING ip.line`)) as unknown as unknown[]).length;
    },
    async outside(dbx, s) {
      const [fennec, mailed] = await Promise.all([
        countOf(dbx, sql`FROM contacts c WHERE ${byContacts(sql`c.id`, s)} AND c.fennec_contact_id IS NOT NULL`),
        countOf(dbx, sql`FROM campaign_recipients r WHERE ${byContacts(sql`r.contact_id`, s)} AND r.sent_at IS NOT NULL`),
      ]);
      return [
        ...(fennec ? ["Fennec keeps its own copy of their contact: erase it in Fennec."] : []),
        ...(mailed ? [`${mailed === 1 ? "1 email was" : `${mailed} emails were`} delivered to them; the mail service keeps its delivery logs under its terms.`] : []),
      ];
    },
  },
);
