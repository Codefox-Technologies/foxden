import { and, eq, isNotNull, isNull, lte, notExists, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { ownerEmailOf } from "@/lib/ceremony/guards";
import { db, type Db } from "@/lib/db/client";
import { auditEvents, documents, recipients } from "@/lib/db/schema";
import { isParticipantRole } from "@/lib/documents/roles";
import { expiryNotice } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { notifyDocumentEvent } from "@/lib/notifications/service";

/**
 * Status is derived, so a document past expiresAt is already expired and nothing updates it here. The
 * `expired` audit event marks that this sweep processed it and stops a second run. The seal and anchor jobs,
 * the webhook and the notices go in the same transaction.
 */

function dueConds(now: Date) {
  return and(
    eq(documents.kind, "document"),
    isNull(documents.deletedAt),
    isNotNull(documents.sentAt),
    isNull(documents.completedAt),
    isNull(documents.declinedAt),
    isNull(documents.voidedAt),
    lte(documents.expiresAt, now),
    notExists(
      db
        .select({ one: sql`1` })
        .from(auditEvents)
        .where(and(eq(auditEvents.documentId, documents.id), eq(auditEvents.type, "expired"))),
    ),
  );
}

export async function expireDueDocuments(dbx: Db, now: Date = new Date()): Promise<number> {
  const candidates = await dbx
    .select({ id: documents.id })
    .from(documents)
    .where(dueConds(now));
  let expired = 0;
  for (const { id } of candidates) {
    await dbx.transaction(async (tx) => {
      // Re-check under a row lock, as complete and decline do: a concurrent completion blocks, and the re-check then
      // sees completedAt and skips.
      const [doc] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), dueConds(now)))
        .for("update");
      if (!doc) return;

      const { seq, eventHash } = await appendEvent(tx, {
        documentId: id,
        type: "expired",
        payload: {},
      });
      await enqueueJob(tx, "seal.terminal", { documentId: id }, {
        idempotencyKey: `seal:${id}`,
      });
      await enqueueJob(tx, "chain.anchor", { documentId: id, seq, headHash: eventHash }, {
        idempotencyKey: `anchor:${id}:${seq}`,
        maxAttempts: 11, // the same as seal.timestamp: backoff spreads over about 24 h of TSA outage
      });
      await emitWebhookEvent(tx, "document.expired", doc);
      await notifyDocumentEvent(tx, { event: "document.expired", doc });

      const owner = await ownerEmailOf(tx, doc.ownerId);
      if (owner) {
        await enqueueJob(tx, "email.send", { ...expiryNotice({ doc, to: owner }) });
      }
      // Invited and unfinished: the parties still asked to act.
      const rcps = await tx.select().from(recipients).where(eq(recipients.documentId, id));
      for (const r of rcps) {
        if (!isParticipantRole(r.role) || !r.sentAt || r.completedAt || r.declinedAt) continue;
        await enqueueJob(tx, "email.send", {
          ...expiryNotice({ doc, to: r.email, recipientId: r.id }),
        });
      }
      expired++;
    });
  }
  return expired;
}
