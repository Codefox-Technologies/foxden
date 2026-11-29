import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { canonicalize } from "@/lib/audit/canonical";
import { auditEvents, documents, fields } from "@/lib/db/schema";

/**
 * Spec §12.4: the hash of what a signer was shown — source PDF digest plus
 * every inserted field value across ALL recipients, canonicalized (RFC 8785)
 * so key order can never change the hash.
 */
export function presentedStateHash(sourceSha256: string, values: Record<string, string>): string {
  return createHash("sha256")
    .update(`${sourceSha256}:${canonicalize(values)}`)
    .digest("hex");
}

async function docSourceSha256(dbx: DbOrTx, documentId: string): Promise<string> {
  const [row] = await dbx
    .select({ sourceSha256: documents.sourceSha256 })
    .from(documents)
    .where(eq(documents.id, documentId));
  if (!row?.sourceSha256) throw new Error(`document ${documentId} has no sourceSha256`);
  return row.sourceSha256;
}

/** Hash the presented state as the fields table stands right now. */
export async function currentPresentedState(dbx: DbOrTx, documentId: string): Promise<string> {
  const sourceSha256 = await docSourceSha256(dbx, documentId);
  const rows = await dbx
    .select({ id: fields.id, value: fields.value, signatureImageKey: fields.signatureImageKey })
    .from(fields)
    .where(and(eq(fields.documentId, documentId), isNotNull(fields.insertedAt)));
  const values: Record<string, string> = {};
  for (const row of rows) {
    // Signature fields contribute their image ref; everything else its value.
    const contribution = row.signatureImageKey ?? row.value;
    if (contribution == null) throw new Error(`inserted field ${row.id} has no value`);
    values[row.id] = contribution;
  }
  return presentedStateHash(sourceSha256, values);
}

/**
 * The golden check: rebuild the presented state at any point in the ceremony
 * from the evidence log alone — replay field_completed/field_cleared up to
 * atSeq. A completed event missing its value fails loudly: a recompute that
 * silently skips evidence is worse than one that fails.
 */
export async function recomputeFromLog(dbx: DbOrTx, documentId: string, atSeq: number): Promise<string> {
  const sourceSha256 = await docSourceSha256(dbx, documentId);
  const rows = await dbx
    .select({ seq: auditEvents.seq, type: auditEvents.type, payload: auditEvents.payload })
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, documentId), lte(auditEvents.seq, atSeq)))
    .orderBy(asc(auditEvents.seq));
  const values: Record<string, string> = {};
  for (const row of rows) {
    if (row.type === "field_completed") {
      const { fieldId, value } = row.payload as { fieldId: string; value?: string };
      if (typeof value !== "string")
        throw new Error(
          `field_completed at seq ${row.seq} has no value: cannot recompute presented state`,
        );
      values[fieldId] = value;
    } else if (row.type === "field_cleared") {
      const { fieldId } = row.payload as { fieldId: string };
      delete values[fieldId];
    }
  }
  return presentedStateHash(sourceSha256, values);
}

/**
 * The exported golden check (spec §12.4): every event that recorded a
 * presented-state hash must be reproducible from the log alone. Returns the
 * first seq whose stored hash a replay cannot reproduce.
 */
export async function verifyPresentedState(
  dbx: DbOrTx, documentId: string,
): Promise<{ ok: true } | { ok: false; seq: number }> {
  const rows = await dbx
    .select({ seq: auditEvents.seq, hash: auditEvents.presentedStateHash })
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, documentId), isNotNull(auditEvents.presentedStateHash)))
    .orderBy(asc(auditEvents.seq));
  for (const row of rows) {
    if ((await recomputeFromLog(dbx, documentId, row.seq)) !== row.hash)
      return { ok: false, seq: row.seq };
  }
  return { ok: true };
}
