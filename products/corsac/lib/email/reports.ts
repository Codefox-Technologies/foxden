import { eq } from "drizzle-orm";
import type { ProviderReport } from "@codefox/shared/email/provider-reports.ts";
import { appendEvent } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { documents } from "@/lib/db/schema";
import { recordBounce } from "./blocked";

/** Audit events reference documents: a purged document's late webhook must not fail forever. */
async function documentExists(id: string): Promise<boolean> {
  const [row] = await db.select({ id: documents.id }).from(documents).where(eq(documents.id, id)).limit(1);
  return row !== undefined;
}

/**
 * Our ids come back in the tags attached at send (`./transport.ts`). A bounce that is not temporary blocks
 * future sends (`./blocked.ts`). A complaint only blocks the address: it is not evidence. A report without our
 * tags, or for a document that is gone, writes nothing it cannot.
 */
export async function applyMailReport(report: ProviderReport): Promise<void> {
  const { document_id: documentId, recipient_id: recipientId, email_type: emailType } = report.tags;
  // email_type is on every mail we send: without it the event is another app's on the same Resend account.
  if (!emailType) return;

  if (report.type === "delivered") {
    if (!documentId || !recipientId || !(await documentExists(documentId))) return;
    await appendEvent(db, { documentId, type: "email_delivered", payload: { recipientId, emailType } });
  } else if (report.type === "bounced") {
    const audited = documentId && recipientId && (await documentExists(documentId));
    // The write and its audit event commit together.
    await db.transaction(async (tx) => {
      await recordBounce(tx, report.to, report.bounceType ?? null);
      if (audited) {
        await appendEvent(tx, {
          documentId,
          type: "email_bounced",
          payload: { recipientId, emailType, bounceType: report.bounceType ?? undefined },
        });
      }
    });
  } else if (report.type === "complained") {
    await recordBounce(db, report.to, "complaint");
  }
}
