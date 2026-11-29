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
 * GDPR Art. 17 erasure for one signer — the body behind
 * scripts/erase-recipient.ts.
 *
 * Corsac redacts ceremony PII where it is SEVERABLE and retains the sealed
 * record and audit chain under the Art. 17(3)(e) legal-claims ground. The line
 * between the two is technical, not discretionary:
 *
 * Erased — nothing else is covered by a hash, so overwriting changes nothing
 * another party can verify:
 *   recipients.{name, email, decline_reason, delegated_from},
 *   access_log.{ip, user_agent}
 * plus the four operational tables §7's own table omits, which hold copies of
 * the address: job_outbox.payload, api_idempotency.body,
 * webhook_deliveries.payload, email_bounces.email.
 *
 * Retained, and why it cannot be severed:
 *   audit_events.*   — actor identity is INSIDE canonical_bytes, and
 *                      event_hash = SHA-256(prev_hash ‖ canonical_bytes).
 *                      Editing any of it breaks the chain from that event
 *                      forward, for every party, permanently.
 *   fields.*         — hash-covered by the presented-state hash and stamped
 *                      into the sealed PDF.
 *   chain_anchors.*  — third-party RFC 3161 tokens over a chain head.
 *   artifact_revisions + the stored objects — covered by the PKCS#7 signature.
 *
 * Consequently this module never calls deleteObject and never writes
 * documents.deleted_at. Erasure is not deletion, and deletion is not erasure.
 */

/** §7: a stable placeholder, never NULL — a blank is indistinguishable from
 *  "this ceremony had no recipient", which is a different fact. */
export const ERASED = "[erased]";

export interface ErasureScope {
  /** Matching `recipients` rows. */
  recipientRows: number;
  /** Documents those rows belong to — the chain-reverify set. */
  documentIds: string[];
  /** `job_outbox` rows whose payload carries the address. */
  jobRows: number;
}

export interface ErasureResult {
  scope: ErasureScope;
  /** Rows left untouched because a handler held them; re-run once they settle. */
  runningJobs: { id: string; kind: string }[];
  chains: { documentId: string; ok: boolean; brokenAtSeq?: number }[];
}

/** Addresses are stored as the sender typed them; the same mailbox in a
 *  different case is the same request. */
function normalize(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * The address appears at different depths — top level for `email.send`, one
 * level down inside a `webhook.deliver` envelope — so these match on the
 * rendered JSON rather than on a column path.
 */
function payloadCarries(column: unknown, target: string) {
  return sql`lower(${column}::text) LIKE ${`%${target}%`}`;
}

/**
 * A signer who delegated left their address on the row they handed over
 * (`delegated_from`, "Name <email>", migration 0028), so that row is theirs to
 * erase too even though its `email` is now somebody else's.
 */
function delegatedFromCarries(target: string) {
  return sql`lower(${recipients.delegatedFrom}) LIKE ${`%<${target}>%`}`;
}

/** Read-only: what an erasure would touch. Backs the script's dry run. */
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
 * Apply the erasure, then re-verify the hash chain of every affected document
 * (§7 step 6) — an erasure that broke a chain is an incident, not a completed
 * request, and the only way to know is to check.
 *
 * One transaction for the writes: a half-applied erasure is worse than either
 * end state, because nothing tells the operator which half landed.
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

    // access_log holds no recipient reference: a `downloaded`/`verified` row
    // records an access to the DOCUMENT by an IP that cannot be attributed to
    // a person. Per-document is therefore the only scope that reliably covers
    // the requester's own accesses, and it is what §7's table means by listing
    // the columns unqualified.
    await tx
      .update(accessLog)
      .set({ ip: ERASED, userAgent: ERASED })
      .where(inArray(accessLog.documentId, scope.documentIds));

    // job_outbox payloads carry `to`, the recipient's name, and rendered HTML
    // holding a live signing link. The outbox is a work queue, not the
    // evidentiary record — audit_events is — so these rows are deleted rather
    // than blanked, exactly as the test-mode purge already treats them.
    // A `running` row is never touched: its handler is mid-flight, and
    // deleting it underneath produces FK errors and orphaned bytes.
    await tx.delete(jobOutbox).where(and(carriers, ne(jobOutbox.status, "running")));

    // Stored 2xx response bodies for /api/v1 replays. A cache: dropping a row
    // only means a repeated Idempotency-Key re-executes instead of replaying.
    await tx
      .delete(apiIdempotency)
      .where(payloadCarries(apiIdempotency.body, target));

    // The delivery LOG is kept — an operator needs to know a webhook fired,
    // and attempt/status/timestamps carry no PII — and only its payload is
    // emptied. Nothing reads the payload back; it exists for debugging.
    await tx
      .update(webhookDeliveries)
      .set({ payload: { erased: true } })
      .where(payloadCarries(webhookDeliveries.payload, target));

    // The suppression list is keyed BY the address, so there is no placeholder
    // to write — the row IS the PII. Dropping it un-suppresses the mailbox,
    // which is moot for someone who has asked to be forgotten.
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
