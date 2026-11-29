import type { Role } from "@codefox/shared/access";
import { and, asc, eq, inArray } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { artifactRevisions, auditEvents, documents, fields, recipients } from "@/lib/db/schema";
import { getInstanceSettings } from "@/lib/settings";
import type { FieldRow } from "./fields";
import type { RecipientRow } from "./recipients";
import { getDocument, listDocuments } from "./service";

/** Read models for the dashboard pages. No mutations here. */

export type DocumentRow = typeof documents.$inferSelect;
export type ArtifactRevisionRow = typeof artifactRevisions.$inferSelect;

export type DocumentListRow = NonNullable<Awaited<ReturnType<typeof getDocument>>> & {
  recipients: RecipientRow[];
};

export async function listDocumentsWithRecipients(
  dbx: DbOrTx,
  opts: {
    limit?: number;
    before?: { createdAt: string; id: string };
    includeTest?: boolean;
    kind?: "document" | "template";
    ownerId?: string;
    viewer?: { id: string; role: Role; email?: string | null };
    bulkBatchId?: string;
    archived?: boolean;
  } = {},
): Promise<DocumentListRow[]> {
  const docs = await listDocuments(dbx, opts);
  if (docs.length === 0) return [];
  const rows = await dbx
    .select()
    .from(recipients)
    .where(inArray(recipients.documentId, docs.map((d) => d.id)))
    .orderBy(asc(recipients.orderIndex));
  const byDoc = new Map<string, RecipientRow[]>();
  for (const r of rows) {
    const list = byDoc.get(r.documentId) ?? [];
    list.push(r);
    byDoc.set(r.documentId, list);
  }
  return docs.map((d) => ({ ...d, recipients: byDoc.get(d.id) ?? [] }));
}

/**
 * Resolve a public verification token to its document. Tombstoned
 * (deletedAt) documents STILL resolve — spec §10: counterparty access
 * survives sender deletion. Unsealed documents have no token, so a miss
 * is a 404 by definition.
 */
export async function resolveVtoken(dbx: DbOrTx, vtoken: string): Promise<DocumentRow | null> {
  const [row] = await dbx
    .select()
    .from(documents)
    .where(eq(documents.verificationToken, vtoken))
    .limit(1);
  return row ?? null;
}

export async function listRevisions(dbx: DbOrTx, documentId: string): Promise<ArtifactRevisionRow[]> {
  return dbx
    .select()
    .from(artifactRevisions)
    .where(eq(artifactRevisions.documentId, documentId))
    .orderBy(asc(artifactRevisions.revision));
}

export type TimestampStatus = "timestamped" | "pending" | "failed" | "none";

/**
 * Honest trusted-timestamp status (spec §6): `failed` means a
 * timestamp_failed event exists and no revision 2 ever landed; `none`
 * means unsealed, or the TSA was skipped (test mode / disabled / no URLs).
 */
export async function timestampStatusOf(
  dbx: DbOrTx,
  doc: Pick<DocumentRow, "id" | "testMode">,
  revisions: ArtifactRevisionRow[],
): Promise<TimestampStatus> {
  if (!revisions.some((r) => r.revision === 1)) return "none"; // unsealed
  if (revisions.some((r) => r.revision === 2)) return "timestamped";
  const [failed] = await dbx
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, doc.id), eq(auditEvents.type, "timestamp_failed")))
    .limit(1);
  if (failed) return "failed";
  const { tsaUrls } = await getInstanceSettings(dbx);
  if (doc.testMode || !env().TSA_ENABLED || tsaUrls.length === 0) return "none";
  return "pending";
}

export interface DocumentDetail {
  doc: NonNullable<Awaited<ReturnType<typeof getDocument>>>;
  recipients: RecipientRow[];
  fields: FieldRow[];
  revisions: ArtifactRevisionRow[];
  timestampStatus: TimestampStatus;
  verifyUrl: string | null;
}

export async function getDocumentDetail(dbx: DbOrTx, id: string): Promise<DocumentDetail | null> {
  const doc = await getDocument(dbx, id);
  if (!doc || doc.deletedAt) return null;
  const rcps = await dbx
    .select()
    .from(recipients)
    .where(eq(recipients.documentId, id))
    .orderBy(asc(recipients.orderIndex)); // Postgres: NULLS LAST for ASC
  const flds = await dbx.select().from(fields).where(eq(fields.documentId, id));
  const revisions = await listRevisions(dbx, id);
  return {
    doc,
    recipients: rcps,
    fields: flds,
    revisions,
    timestampStatus: await timestampStatusOf(dbx, doc, revisions),
    verifyUrl: doc.verificationToken ? `${env().BASE_URL}/verify/${doc.verificationToken}` : null,
  };
}
