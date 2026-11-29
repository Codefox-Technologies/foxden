import { eq, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { documents, emailBounces, users } from "@/lib/db/schema";
import { registerHandler } from "@/lib/jobs/handlers";
import { isGuestAddress } from "@/lib/playground";
import { getObject } from "@/lib/storage";
import { type MailMessage, sendMail } from "./transport";

/**
 * `email.send` job handler. Registered explicitly by the worker at boot
 * (never at import time — unit isolation). A throw here fails the job and
 * the outbox retries with backoff.
 *
 * Delivery guards, in order (spec §8/§9):
 * 1. Bounce gate — an email_bounces row (always lowercased) suppresses
 *    every future send to that address.
 * 2. Test-mode gate — a test-mode document's mail delivers only to
 *    instance users' addresses (case-insensitive); anything else is
 *    suppressed. The "dashboard preview" is the §9 jobs view showing the
 *    completed job's payload — no extra storage.
 * A suppressed send completes the job WITHOUT calling sendMail and appends
 * `email_suppressed` when the message carries a documentId (pre-creation
 * OTP mail has no chain to append to — the gate still holds, silently).
 *
 * Audit: `email_accepted` is appended only for the smtp path (`accepted` =
 * next-hop 250) and only when the message carries documentId + recipientId.
 * The resend path's delivery events arrive via /api/hooks/email. Backend
 * `none` stops the message at the transport: `email_suppressed` (`mail_off`)
 * records that, so a request that never left still reads as unsent after the
 * operator turns mail on.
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
      return; // job completes; the payload stays visible as the preview
    }

    if (msg.attachmentKeys) {
      // Jsonb payloads carry object refs, never bytes — resolve them here.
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
    // The send is an irreversible external side effect. Once SMTP has accepted,
    // a failure recording the audit event must NOT fail the job — a retry would
    // resend the same invite/OTP/artifact. Record best-effort; log if it fails.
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

async function suppressionReason(msg: MailMessage): Promise<"bounced" | "test_mode" | "guest_no_email" | null> {
  const to = msg.to.toLowerCase();

  // A playground guest has no mailbox (lib/playground.ts): nothing is ever sent to the placeholder.
  if (isGuestAddress(to)) return "guest_no_email";

  const [bounce] = await db
    .select({ email: emailBounces.email })
    .from(emailBounces)
    .where(eq(emailBounces.email, to))
    .limit(1);
  if (bounce) return "bounced";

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
