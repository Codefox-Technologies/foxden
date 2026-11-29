import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { files, responses, uploadSessions } from "@/lib/db/schema";

/** Fixed chunk size every part except the last must match exactly (spec §10). */
export const PART_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Ceiling on one draft's unpurged files + open sessions. */
export const DRAFT_TOTAL_BYTES = 100 * 1024 * 1024;
/** Ceiling across all of one form's unsubmitted drafts. */
export const FORM_DRAFTS_TOTAL_BYTES = 2 * 1024 ** 3;
/** Ceiling across every unsubmitted draft on the instance. */
export const INSTANCE_DRAFTS_TOTAL_BYTES = 20 * 1024 ** 3;
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const liveSession = () => and(isNull(uploadSessions.completedAt), gt(uploadSessions.expiresAt, sql`now()`));

async function total(q: Promise<Array<{ total: string | number | null }>>): Promise<number> {
  const [row] = await q;
  return Number(row?.total ?? 0);
}

/**
 * Bytes one draft already accounts for: unpurged stored files PLUS the
 * declared sizes of its incomplete unexpired sessions — so parallel
 * sessions can't slip under the quota before any byte lands.
 */
export async function draftUploadBytes(dbx: DbOrTx, responseId: string): Promise<number> {
  const stored = await total(dbx.select({ total: sql<string>`coalesce(sum(${files.size}), 0)` }).from(files)
    .where(and(eq(files.responseId, responseId), isNull(files.purgedAt))));
  const pending = await total(dbx.select({ total: sql<string>`coalesce(sum(${uploadSessions.declaredSize}), 0)` }).from(uploadSessions)
    .where(and(eq(uploadSessions.responseId, responseId), liveSession())));
  return stored + pending;
}

/**
 * Bytes the unsubmitted drafts hold (per form when `formId` is given,
 * instance-wide otherwise): unpurged stored files PLUS the bytes their
 * incomplete unexpired sessions have RECEIVED. Declared sizes do not count
 * here, so a session that sends nothing reserves nothing that could block
 * other respondents; acceptPart checks these quotas again as each part lands,
 * so parallel sessions still can't push past them.
 */
export async function unsubmittedUploadBytes(dbx: DbOrTx, formId?: string): Promise<number> {
  const draft = formId === undefined ? eq(responses.status, "draft") : and(eq(responses.status, "draft"), eq(responses.formId, formId));
  const stored = await total(dbx.select({ total: sql<string>`coalesce(sum(${files.size}), 0)` }).from(files)
    .innerJoin(responses, eq(files.responseId, responses.id))
    .where(and(draft, isNull(files.purgedAt))));
  const pending = await total(dbx.select({ total: sql<string>`coalesce(sum(${uploadSessions.receivedBytes}), 0)` }).from(uploadSessions)
    .innerJoin(responses, eq(uploadSessions.responseId, responses.id))
    .where(and(draft, liveSession())));
  return stored + pending;
}
