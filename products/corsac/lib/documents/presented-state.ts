import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull, lte } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { canonicalize } from "@/lib/audit/canonical";
import { auditEvents, documents, fields } from "@/lib/db/schema";

/**
 * The hash of what a signer was shown: the source PDF digest and every inserted value across all recipients,
 * canonicalized (RFC 8785) so key order cannot change it.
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

export async function currentPresentedState(dbx: DbOrTx, documentId: string): Promise<string> {
  const sourceSha256 = await docSourceSha256(dbx, documentId);
  const rows = await dbx
    .select({ id: fields.id, value: fields.value, signatureImageKey: fields.signatureImageKey })
    .from(fields)
    .where(and(eq(fields.documentId, documentId), isNotNull(fields.insertedAt)));
  const values: Record<string, string> = {};
  for (const row of rows) {
    // A signature field contributes its image key, everything else its value.
    const contribution = row.signatureImageKey ?? row.value;
    if (contribution == null) throw new Error(`inserted field ${row.id} has no value`);
    values[row.id] = contribution;
  }
  return presentedStateHash(sourceSha256, values);
}

/**
 * Rebuilds the presented state from the evidence log alone, up to atSeq. A completed event without its value
 * must fail loudly, never be skipped.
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

/** Returns the first seq whose stored hash a replay of the log cannot reproduce. */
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
