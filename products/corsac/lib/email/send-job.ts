import { eq, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { documents, users } from "@/lib/db/schema";
import { registerHandler } from "@/lib/jobs/handlers";
import { isGuestAddress } from "@/lib/playground";
import { getObject } from "@/lib/storage";
import { emailBlockFor } from "./blocked";
import { type MailMessage, sendMail } from "./transport";

/**
 * Registered by the worker at boot, never at import. A throw fails the job and the outbox retries.
 * Guards, in order: an address that bounced for good or complained gets nothing (./blocked.ts); a test-mode
 * document's mail goes only to instance users' addresses. A suppressed send completes the job without sending
 * and appends `email_suppressed` when the message carries a documentId.
 * `email_accepted` is appended only on the smtp path (next-hop 250); resend's delivery events arrive through
 * /api/hooks/email. With backend `none`, `email_suppressed` (`mail_off`) keeps the request reading as unsent
 * after mail is turned on.
 */
export function registerEmailHandlers(): void {
  registerHandler("email.send", async (payload, _job) => {
    const msg = payload as unknown as MailMessage;

    const reason = await suppressionReason(msg);
    if (reason) {
      if (msg.documentId) {
        await appendEvent(db, {
          documentId: msg.documentId,
          type: "email_suppressed",
          payload: { recipientId: msg.recipientId, emailType: msg.emailType, reason },
        });
      }
      return; // job completes; the payload stays as the preview
    }

    if (msg.attachmentKeys) {
      // The payload carries object refs, never bytes.
      msg.attachments = await Promise.all(
        msg.attachmentKeys.map(async (a) => ({
          filename: a.filename,
          content: await getObject(a.fileKey),
        })),
      );
    }
    const result = await sendMail(msg);
    if (result.outcome === "suppressed" && msg.documentId) {
      await appendEvent(db, {
        documentId: msg.documentId,
        type: "email_suppressed",
        payload: { recipientId: msg.recipientId, emailType: msg.emailType, reason: "mail_off" },
      });
    }
    // The send cannot be undone: once SMTP has accepted, a failure to record the audit event must not fail the
    // job, or a retry would send the same mail again. Record best effort, and log.
    if (result.outcome === "accepted" && msg.documentId && msg.recipientId) {
      try {
        await appendEvent(db, {
          documentId: msg.documentId,
          type: "email_accepted",
          payload: { recipientId: msg.recipientId, emailType: msg.emailType, relay: result.relay },
        });
      } catch (e) {
        console.error(
          `[email.send] delivered but failed to record email_accepted for ${msg.documentId}/${msg.recipientId}:`,
          e instanceof Error ? e.message : e,
        );
      }
    }
  });
}

async function suppressionReason(msg: MailMessage): Promise<"bounced" | "complaint" | "test_mode" | "guest_no_email" | null> {
  const to = msg.to.toLowerCase();

  // A playground guest has no mailbox: nothing is ever sent to the placeholder.
  if (isGuestAddress(to)) return "guest_no_email";

  const block = await emailBlockFor(db, to);
  if (block) return block;

  if (msg.documentId) {
    const [doc] = await db
      .select({ testMode: documents.testMode })
      .from(documents)
      .where(eq(documents.id, msg.documentId))
      .limit(1);
    if (doc?.testMode) {
      const [user] = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`lower(${users.email}) = ${to}`)
        .limit(1);
      if (!user) return "test_mode";
    }
  }
  return null;
}
