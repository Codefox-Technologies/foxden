import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { emailMessages } from "@/db/schema";
import { brandSender, type getSendingBrand } from "@/modules/brands/service";
import { markEmailFailed, markEmailSent } from "./service";
import { sendMail } from "./transport";

/**
 * Sent while the person waits. The caller has already checked them against the record and the contact
 * against having unsubscribed. `record` runs with the mail marked sent, in one transaction. A mail the
 * service did not confirm throws `words.failed` and records nothing. One that went out and could not be
 * recorded throws `words.unrecorded`, never a failure to send, which would make them send the customer a
 * second one.
 */
export async function sendLetter(
  db: Db,
  letter: {
    brand: NonNullable<Awaited<ReturnType<typeof getSendingBrand>>>;
    to: { contactId: string; email: string };
    dealId: string | null;
    sender: { id: string; email: string };
    mail: { subject: string; html: string; text: string };
    attachments?: Parameters<typeof sendMail>[0]["attachments"];
    words: { failed: string; unrecorded: string };
    record: (tx: DbOrTx, emailMessageId: string) => Promise<void>;
  },
  Refusal: new (message: string) => Error,
): Promise<void> {
  const { brand, to, sender, mail } = letter;
  const id = newId("eml");
  await db.insert(emailMessages).values({
    id, brandId: brand.id, contactId: to.contactId, dealId: letter.dealId, toEmail: to.email,
    subject: mail.subject, bodyHtml: mail.html, bodyText: mail.text, status: "queued",
  });
  let sent: { id: string | null };
  try {
    // A person's own letter, and an answer is wanted.
    sent = await sendMail({ from: brandSender(brand), to: to.email, replyTo: sender.email, ...mail, byPerson: true, ...(letter.attachments ? { attachments: letter.attachments } : {}) });
  } catch (err) {
    console.error("[letter] a mail could not be sent", err);
    await markEmailFailed(db, id, err instanceof Error ? err.message : String(err));
    throw new Refusal(letter.words.failed);
  }
  try {
    await db.transaction(async (tx) => {
      await markEmailSent(tx, id, sent.id, sender.id);
      await letter.record(tx, id);
    });
  } catch (err) {
    console.error("[letter] a mail went out and could not be recorded", err);
    throw new Refusal(letter.words.unrecorded);
  }
}
