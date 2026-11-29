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
 * The expiry sweep body (spec §9). Status is derived, so a document past
 * its expiresAt is ALREADY expired — this sweep performs no document
 * UPDATE. What it adds is the durable "we processed this expiry" marker:
 * the `expired` audit event, which also gates re-runs (NOT EXISTS below).
 * Each due doc then gets the standard terminal fan-out in one per-doc
 * transaction: seal + anchor jobs, the document.expired webhook, and
 * expiry notices to the owner and every invited, unfinished signer.
 * Wiring into the hourly tick is Task 5.
 */

/** Live sent doc past its window, not otherwise terminal, not yet processed. */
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
      // Re-check under a row lock. The audit-chain seq index already makes a
      // torn expired/completed pair impossible (one appendEvent loses the seq
      // and aborts), but locking the document row here mirrors complete/decline
      // and closes the window explicitly rather than relying on that emergent
      // arbitration — a concurrent completion blocks, and this sweep's re-check
      // then sees completedAt set and skips.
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
        maxAttempts: 11, // §6 TSA-outage parity with seal.timestamp: backoff spreads ≈ 24 h
      });
      await emitWebhookEvent(tx, "document.expired", doc);
      await notifyDocumentEvent(tx, { event: "document.expired", doc });

      const owner = await ownerEmailOf(tx, doc.ownerId);
      if (owner) {
        await enqueueJob(tx, "email.send", { ...expiryNotice({ doc, to: owner }) });
      }
      // Invited (sentAt), unfinished signers — the parties still on the hook.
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
