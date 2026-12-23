import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { suppressAddresses } from "@/lib/audience/suppressions";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, enrolments, instanceSettings, outreachMailboxes, sequences } from "@/lib/db/schema";
import { FREE_MAIL } from "@/lib/paid/freemail";
import { tellPerson } from "@/lib/notifications/tell";
import type { ReadOutreachMessage } from "../mail/handlers";
import { replyActivity } from "../activity";
import { queueReplySort } from "../ai/sort";
import { outreachReplied } from "../events";
import { noToAllEmail } from "../no";
import { stopFor } from "./stop";
import { addBusinessDays } from "./window";

/**
 * Each message acts in its own transaction, so a reply stops its sequence within the minute of landing. A stop
 * request stops them everywhere, with the do-not-mail entry and Fennec's unsubscribe; an out-of-office pauses them
 * until the day it names (else five business days, at most thirty); a hard bounce stops them and lists the address; a
 * block notice pauses the mailbox. Nothing is ever answered automatically.
 */

const domainOf = (email: string | null | undefined): string | null => (email && email.includes("@") ? email.split("@")[1]!.toLowerCase() : null);

async function companyOthers(tx: DbOrTx, sequenceId: string, enrolmentId: string, contactId: string | null): Promise<string[]> {
  if (!contactId) return [];
  const [me] = await tx.select({ company: contacts.company, email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, contactId));
  if (!me) return [];
  // A free-mail domain is a person's own address, not a company: only the company's name matches there.
  const own = domainOf(me.email);
  const domain = own && !FREE_MAIL.includes(own) ? own : null;
  const rows = await tx
    .select({ id: enrolments.id, company: contacts.company, email: contacts.normalizedEmail })
    .from(enrolments)
    .innerJoin(contacts, eq(contacts.id, enrolments.contactId))
    .where(and(eq(enrolments.sequenceId, sequenceId), ne(enrolments.id, enrolmentId), inArray(enrolments.state, ["waiting", "active", "paused"])));
  return rows.filter((r) => (me.company && r.company && r.company.trim().toLowerCase() === me.company.trim().toLowerCase()) || (domain && domainOf(r.email) === domain)).map((r) => r.id);
}

/** To the mailbox's owner only. */
async function tellOwner(tx: DbOrTx, row: ReadOutreachMessage["row"], enrolment: NonNullable<ReadOutreachMessage["enrolment"]>): Promise<void> {
  if (!row.mailboxId) return;
  const [box] = await tx.select({ ownerId: outreachMailboxes.ownerId }).from(outreachMailboxes).where(eq(outreachMailboxes.id, row.mailboxId));
  const [seq] = await tx.select({ name: sequences.name }).from(sequences).where(eq(sequences.id, enrolment.sequenceId));
  const [person] = enrolment.contactId ? await tx.select({ firstName: contacts.firstName, lastName: contacts.lastName }).from(contacts).where(eq(contacts.id, enrolment.contactId)) : [];
  const who = [person?.firstName, person?.lastName].filter(Boolean).join(" ") || row.fromAddress || "Someone";
  await tellPerson(tx, box?.ownerId, {
    topic: "replies",
    tone: "accent",
    title: `${who} replied to ${seq?.name ?? "your outreach"}`,
    body: "Their sequence stopped. The reply waits for you in the Inbox.",
    href: `/inbox?queue=outreach&open=${row.id}`,
    groupKey: `outreach-replies:${enrolment.sequenceId}`,
  });
}

export async function applyOutreachMessage(tx: DbOrTx, m: ReadOutreachMessage): Promise<void> {
  const { row, enrolment } = m;
  const at = row.at;
  const system = { userId: null, via: "system" as const };
  if (row.mailboxId && !row.assignedTo && (row.kind === "reply" || row.kind === "stop_request" || row.kind === "unmatched")) {
    await tx.execute(sql`UPDATE outreach_messages SET assigned_to = (SELECT owner_id FROM outreach_mailboxes WHERE id = ${row.mailboxId}) WHERE id = ${row.id}`);
  }
  switch (row.kind) {
    case "reply": {
      // A reply whose sender could not be verified stops nothing: it waits in the Inbox for a person.
      if (!enrolment || row.unverified) return;
      await stopFor(tx, { enrolmentId: enrolment.id }, "replied", system, { at });
      // Never the reply's words.
      await replyActivity(tx, { messageId: row.id, contactId: enrolment.contactId, sequenceId: enrolment.sequenceId, at, label: row.label ?? null });
      await outreachReplied(tx, { messageId: row.id, enrolmentId: enrolment.id, sequenceId: enrolment.sequenceId, contactId: enrolment.contactId, label: row.label ?? null, at });
      await queueReplySort(tx, row.id);
      await tellOwner(tx, row, enrolment);
      const [settings] = await tx.select({ rule: instanceSettings.outreachCompanyReply }).from(instanceSettings).limit(1);
      const rule = settings?.rule ?? "stop_others";
      if (rule === "nothing") return;
      const others = await companyOthers(tx, enrolment.sequenceId, enrolment.id, enrolment.contactId);
      for (const id of others) {
        if (rule === "stop_others") await stopFor(tx, { enrolmentId: id }, "company_replied", system, { at });
        else await tx.update(enrolments).set({ state: "paused" }).where(and(eq(enrolments.id, id), eq(enrolments.state, "active")));
      }
      return;
    }
    case "stop_request": {
      // An unverified stop is honoured for that person's own enrolments (a real no may be in it), but writes no
      // company-wide do-not-mail entry and no Fennec unsubscribe until a person confirms it in the Inbox.
      if (row.unverified) {
        if (enrolment?.contactId) await stopFor(tx, { contactId: enrolment.contactId }, "opted_out", system, { at });
        else if (row.fromAddress) await stopFor(tx, { address: row.fromAddress }, "opted_out", system, { at });
        return;
      }
      await noToAllEmail(tx, { contactId: enrolment?.contactId ?? null, enrolmentId: enrolment?.id, from: row.fromAddress }, system, { at });
      return;
    }
    case "out_of_office": {
      // An unverified away notice pauses nobody: anyone could write one to delay a person.
      if (!enrolment || row.unverified) return;
      const latest = new Date(at.getTime() + 30 * 86_400_000);
      const until = m.returnsOn && m.returnsOn.getTime() > at.getTime() ? (m.returnsOn.getTime() < latest.getTime() ? m.returnsOn : latest) : addBusinessDays(at, 5, "UTC");
      await tx.update(enrolments).set({ state: "paused", pausedUntil: until }).where(and(eq(enrolments.id, enrolment.id), eq(enrolments.state, "active")));
      return;
    }
    case "bounce_hard": {
      if (!enrolment) return;
      const [e] = await tx.select({ address: enrolments.address }).from(enrolments).where(eq(enrolments.id, enrolment.id));
      await stopFor(tx, { enrolmentId: enrolment.id }, "bounced", system, { at });
      if (e?.address) await suppressAddresses(tx, [{ normalizedEmail: e.address, reason: "bounced", source: "outreach" }]);
      // The mailbox's day counted it already: the read counts every bounce it stores (`./sync.ts`).
      return;
    }
    case "blocked": {
      if (row.mailboxId) await tx.update(outreachMailboxes).set({ state: "paused", pausedReason: "blocked", pausedAt: at }).where(and(eq(outreachMailboxes.id, row.mailboxId), eq(outreachMailboxes.state, "active")));
      return;
    }
    default:
      // An automatic reply, a soft bounce, a message that matched nobody: kept as stored, nothing else.
      return;
  }
}
