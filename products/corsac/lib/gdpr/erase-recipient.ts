import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { verifyChain } from "@/lib/audit/log";
import type { Db } from "@/lib/db/client";
import {
  accessLog,
  apiIdempotency,
  emailBounces,
  jobOutbox,
  recipients,
  webhookDeliveries,
} from "@/lib/db/schema";

/**
 * GDPR Art. 17 erasure for one signer. PII is erased where nothing else is hashed over it: recipients.{name,
 * email, decline_reason, delegated_from}, access_log.{ip, user_agent}, and the copies in job_outbox.payload,
 * api_idempotency.body, webhook_deliveries.payload and email_bounces.email.
 * Retained under Art. 17(3)(e), because it cannot be severed:
 * audit_events: actor identity is inside canonical_bytes, so an edit breaks the chain from that event on, for
 * every party.
 * fields: covered by the presented-state hash and stamped into the sealed PDF.
 * chain_anchors: third-party RFC 3161 tokens over a chain head.
 * artifact_revisions and the stored objects: covered by the PKCS#7 signature.
 * So this module never calls deleteObject and never writes documents.deleted_at.
 */

/** Never NULL: a blank would read as "this ceremony had no recipient". */
export const ERASED = "[erased]";

interface ErasureScope {
  recipientRows: number;
  /** The chains to verify again. */
  documentIds: string[];
  jobRows: number;
}

interface ErasureResult {
  scope: ErasureScope;
  /** Left untouched because a handler held them; re-run once they settle. */
  runningJobs: { id: string; kind: string }[];
  chains: { documentId: string; ok: boolean; brokenAtSeq?: number }[];
}

/** Addresses are stored as typed; the same mailbox in a different case is the same request. */
function normalize(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The address sits at different depths (one level down in a `webhook.deliver` envelope), so match on the
 * rendered JSON.
 */
function payloadCarries(column: unknown, target: string) {
  return sql`lower(${column}::text) LIKE ${`%${target}%`}`;
}

/**
 * A signer who delegated left their address in `delegated_from`, so that row is theirs to erase too, though
 * its `email` is now somebody else's.
 */
function delegatedFromCarries(target: string) {
  return sql`lower(${recipients.delegatedFrom}) LIKE ${`%<${target}>%`}`;
}

/** Never writes: backs the script's dry run. */
export async function planErasure(dbx: Db, email: string): Promise<ErasureScope> {
  const target = normalize(email);
  const matched = await dbx
    .select({ id: recipients.id, documentId: recipients.documentId })
    .from(recipients)
    .where(sql`lower(${recipients.email}) = ${target} OR ${delegatedFromCarries(target)}`);
  const [jobs] = await dbx
    .select({ n: sql<number>`count(*)::int` })
    .from(jobOutbox)
    .where(payloadCarries(jobOutbox.payload, target));
  return {
    recipientRows: matched.length,
    documentIds: [...new Set(matched.map((r) => r.documentId))],
    jobRows: jobs?.n ?? 0,
  };
}

/**
 * One transaction for the writes, because nothing would tell the operator which half landed. Then the hash
 * chain of every affected document is verified again.
 */
export async function eraseRecipient(dbx: Db, email: string): Promise<ErasureResult> {
  const target = normalize(email);
  const scope = await planErasure(dbx, target);
  if (scope.recipientRows === 0) {
    return { scope, runningJobs: [], chains: [] };
  }

  const carriers = payloadCarries(jobOutbox.payload, target);

  const runningJobs = await dbx.transaction(async (tx) => {
    await tx
      .update(recipients)
      .set({ name: ERASED, email: ERASED, declineReason: ERASED })
      .where(sql`lower(${recipients.email}) = ${target}`);
    // The row's current holder is somebody else: only the old identity goes.
    await tx
      .update(recipients)
      .set({ delegatedFrom: ERASED })
      .where(delegatedFromCarries(target));

    // access_log holds no recipient reference, so per document is the only scope that reliably covers the
    // requester's own accesses.
    await tx
      .update(accessLog)
      .set({ ip: ERASED, userAgent: ERASED })
      .where(inArray(accessLog.documentId, scope.documentIds));

    // Payloads hold the address, the name and a live signing link. The outbox is a work queue, not evidence, so
    // the rows are deleted. Never a `running` one: its handler is mid-flight.
    await tx.delete(jobOutbox).where(and(carriers, ne(jobOutbox.status, "running")));

    // A cache: a repeated Idempotency-Key runs again instead of replaying.
    await tx
      .delete(apiIdempotency)
      .where(payloadCarries(apiIdempotency.body, target));

    // The delivery log is kept (attempt, status and times carry no PII); only its payload is emptied.
    await tx
      .update(webhookDeliveries)
      .set({ payload: { erased: true } })
      .where(payloadCarries(webhookDeliveries.payload, target));

    // The row is keyed by the address, so there is nothing to blank. Dropping it un-suppresses the mailbox.
    await tx.delete(emailBounces).where(eq(emailBounces.email, target));

    return tx
      .select({ id: jobOutbox.id, kind: jobOutbox.kind })
      .from(jobOutbox)
      .where(and(carriers, eq(jobOutbox.status, "running")));
  });

  const chains = [];
  for (const documentId of scope.documentIds) {
    const result = await verifyChain(dbx, documentId);
    chains.push(
      result.ok
        ? { documentId, ok: true }
        : { documentId, ok: false, brokenAtSeq: result.brokenAtSeq },
    );
  }

  return { scope, runningJobs, chains };
}
