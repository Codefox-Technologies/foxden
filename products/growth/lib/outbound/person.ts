import { sql, type SQL } from "drizzle-orm";
import { byContacts, byMailbox, countOf, notLeft, personOf } from "@/lib/compliance/people/kit";
import type { PersonSubject } from "@/lib/compliance/types";
import { channelPermissions, type EnrolmentRow } from "@/lib/db/schema";
import { linked } from "@/lib/fennec/state";
import { newId } from "@/lib/ids";
import { stopFor } from "./engine/stop";
import { forgetEnrolments } from "./erase";

/**
 * Their messages are found by their contacts and by their address, bare or as "Name <address>". "Stop outreach" is
 * never held.
 */

const bare = (column: SQL): SQL => sql`coalesce(substring(${column} from '<([^>]+)>'), ${column})`;
const byAddress = (column: SQL, s: PersonSubject): SQL => (s.mailboxes.length ? byMailbox(bare(column), s) : sql`false`);
const theirMail = (s: PersonSubject): SQL => sql`(${byContacts(sql`m.contact_id`, s)} OR ${byAddress(sql`m.from_address`, s)} OR ${byAddress(sql`m.to_address`, s)})`;
const theirEnrolments = (s: PersonSubject): SQL => sql`(${byContacts(sql`e.contact_id`, s)} OR ${byAddress(sql`e.address`, s)})`;

export const outreachPerson = personOf(
  "Outreach: sequences, messages and why now",
  [
    {
      kind: "enrolment",
      from: (s) => sql`FROM enrolments e LEFT JOIN sequences q ON q.id = e.sequence_id WHERE ${theirEnrolments(s)}`,
      at: sql`e.created_at`,
      // What was written about them too: their reason, the lines and the booking link frozen for them, the notes, the
      // thread's subject.
      select: sql`q.name AS sequence, e.state, e.stop_reason, e.stopped_at, e.entered_via, e.address, e.region, e.basis,
        e.frozen -> 'reason' AS reason, e.frozen -> 'lines' AS lines, e.frozen -> 'booking_link' AS booking_link,
        e.stop_words, e.ask_note, e.sent_back_note, e.thread ->> 'subject' AS thread_subject`,
      order: sql`e.id`,
    },
    {
      kind: "step",
      from: (s) => sql`FROM enrolment_steps st JOIN enrolments e ON e.id = st.enrolment_id LEFT JOIN sequences q ON q.id = e.sequence_id WHERE ${theirEnrolments(s)}`,
      at: sql`st.created_at`,
      select: sql`q.name AS sequence, st.kind AS step_kind, st.state, st.due_at, st.text, st.skip_reason, st.outcome, st.done_at, st.done_via`,
      order: sql`st.id`,
    },
    {
      kind: "message",
      from: (s) => sql`FROM outreach_messages m WHERE ${theirMail(s)}`,
      at: sql`m.at`,
      select: sql`m.direction, m.channel, m.kind AS message_kind, m.label, m.from_address, m.to_address, m.subject, m.text`,
      order: sql`m.id`,
    },
    {
      kind: "prospect",
      from: (s) => sql`FROM prospects p WHERE ${byContacts(sql`p.contact_id`, s)}`,
      at: sql`p.created_at`,
      select: sql`p.state, p.source, p.region, p.region_how, p.subscriber, p.published_url, p.address_check`,
      order: sql`p.id`,
    },
    {
      kind: "reason",
      from: (s) => sql`FROM prospect_reasons r JOIN prospects p ON p.id = r.prospect_id WHERE ${byContacts(sql`p.contact_id`, s)}`,
      at: sql`r.seen_at`,
      select: sql`r.kind AS reason_kind, r.words, r.source_url`,
      order: sql`r.id`,
    },
    {
      kind: "agreement",
      // Every outreach channel's, with the words they agreed to and how it was recorded.
      from: (s) => sql`FROM channel_permissions cp WHERE ${byContacts(sql`cp.contact_id`, s)}`,
      at: sql`cp.at`,
      select: sql`cp.state, cp.channel, cp.wording, cp.source, cp.evidence`,
      order: sql`cp.id::text`,
    },
  ],
  {
    // Mail found only by the address loses its words and addresses, as `forgetOutreach` clears a contact's; an enrolment
    // held only by the address stops and loses it. A contact Fennec manages that the erase leaves keeps what is at its
    // address.
    async erase(tx, s, left) {
      if (!s.mailboxes.length) return 0;
      for (const address of s.mailboxes) if (!left.addresses.includes(address)) await stopFor(tx, { address }, "removed", { userId: null, via: "system" });
      const enrolled = (await tx.execute(sql`
        SELECT e.id, e.frozen FROM enrolments e
        WHERE e.contact_id IS NULL AND ${byAddress(sql`e.address`, s)} AND ${notLeft(left, { address: sql`e.address` })}`)) as unknown as Array<{ id: string; frozen: EnrolmentRow["frozen"] }>;
      await forgetEnrolments(tx, enrolled, s.mailboxes);
      const mail = (await tx.execute(sql`
        UPDATE outreach_messages m SET text = NULL, subject = NULL, from_address = NULL, to_address = NULL, draft = NULL
        WHERE m.contact_id IS NULL AND (${byAddress(sql`m.from_address`, s)} OR ${byAddress(sql`m.to_address`, s)})
          AND ${notLeft(left, { address: bare(sql`m.from_address`) })} AND ${notLeft(left, { address: bare(sql`m.to_address`) })}
        RETURNING m.id`)) as unknown as unknown[];
      return enrolled.length + mail.length;
    },
    async outside(dbx, s) {
      const [mailed, viaProvider, calls, whatsapp] = await Promise.all([
        countOf(dbx, sql`FROM outreach_messages m WHERE ${theirMail(s)} AND m.direction = 'out' AND m.channel = 'email'`),
        countOf(dbx, sql`FROM outreach_messages m JOIN outreach_mailboxes b ON b.id = m.mailbox_id WHERE ${theirMail(s)} AND b.provider IN ('google', 'microsoft')`),
        countOf(dbx, sql`FROM enrolment_steps st JOIN enrolments e ON e.id = st.enrolment_id WHERE ${theirEnrolments(s)} AND st.kind = 'call'`),
        countOf(dbx, sql`FROM outreach_messages m WHERE ${theirMail(s)} AND m.channel = 'whatsapp'`),
      ]);
      const enrolled = linked() ? await countOf(dbx, sql`FROM enrolments e WHERE ${theirEnrolments(s)}`) : 0;
      return [
        ...(viaProvider ? ["The outreach mailboxes at Google or Microsoft keep their own copies of the emails to and from them: delete them in each mailbox."] : []),
        ...(mailed && !viaProvider ? [`${mailed === 1 ? "1 outreach email was" : `${mailed} outreach emails were`} sent from a company mailbox, which keeps its own copies.`] : []),
        ...(enrolled ? ["Fennec's timeline keeps the outreach entries written about them: erase them in Fennec."] : []),
        ...(calls ? ["Cape keeps the call list rows outreach gave it for them: remove them in Cape."] : []),
        ...(whatsapp ? ["Culpeo keeps the WhatsApp messages to and from them: erase them in Culpeo."] : []),
      ];
    },
    stops: [
      {
        key: "outreach",
        label: "Stop outreach",
        done: "their no to outreach is recorded and every outreach sequence of theirs stopped",
        // Recordable ahead of any sequence.
        applies: async (dbx, s) => s.contactIds.length > 0 || (await countOf(dbx, sql`FROM enrolments e WHERE ${theirEnrolments(s)} AND e.state IN ('waiting', 'active', 'paused')`)) > 0,
        // Never held, and anyone's. It leaves a `withdrawn` outreach agreement on each contact, so no journey, rule or
        // hand-over adds them again; only a person's yes on screen (`recordAgreement`) lifts it.
        async run(db, by, s, opts) {
          const via = opts.via === "tool" ? "tool" : "screen";
          await db.transaction(async (tx) => {
            for (const contactId of s.contactIds) await stopFor(tx, { contactId }, "person", { userId: by.id, via });
            for (const address of s.mailboxes) await stopFor(tx, { address }, "person", { userId: by.id, via });
            const now = new Date();
            const rows = s.contactIds.map((contactId) => ({ id: newId("chp"), contactId, channel: "outreach" as const, state: "withdrawn" as const, wording: null, source: "person" as const, evidence: { from: "stop_outreach", via }, recordedBy: by.id, at: now }));
            if (rows.length) await tx.insert(channelPermissions).values(rows);
          });
        },
      },
    ],
  },
);
