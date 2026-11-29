import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditLog } from "@/db/schema";
import { endedAction } from "./ops";

/**
 * A server action in the activity log: two entries, tied by the job's id. One when an Owner asks, which says only
 * that it was asked for (the job has just started and may yet fail), and one when the job ends, finished or failed
 * with the reason. Both ids are made from the job's, so the entry for the end is written once however many times
 * the job is asked about: a second write meets the same id and changes nothing.
 */
export const askedEntryId = (job: string) => `aud_job_${job}`;
export const endedEntryId = (job: string) => `aud_job_${job}_end`;

export interface AskedEntry { actorIdentityId: string | null; action: string; entityId: string; after: Record<string, unknown> | null }
export interface EndedEntry extends AskedEntry { id: string }

/**
 * The entry for a job's end, from the entry written when it was asked for: the same person, product and
 * parameters (secrets already replaced by the word "set"), under the finished or failed key, with the reason a
 * failure gave. Null for an asking this console did not write under a `..._requested` key.
 */
export function endedEntry(job: string, asked: AskedEntry, state: "done" | "failed", reason: string | null): EndedEntry | null {
  const action = endedAction(asked.action, state);
  if (action === null) return null;
  return {
    id: endedEntryId(job),
    actorIdentityId: asked.actorIdentityId,
    action,
    entityId: asked.entityId,
    after: { ...(asked.after ?? {}), ...(state === "failed" ? { reason: reason ?? "The server did not say why." } : {}) },
  };
}

/** Record that an Owner asked the server for something: written as the job starts. */
export async function logAsked(db: DbOrTx, job: string, entry: AskedEntry): Promise<void> {
  await db.insert(auditLog).values({ id: askedEntryId(job), actorIdentityId: entry.actorIdentityId, action: entry.action, entityType: "server", entityId: entry.entityId, after: entry.after }).onConflictDoNothing();
}

/**
 * Record how a job ended, once. A job nobody asked for from this console (started with the command line, or
 * before this console kept the job's id) has no asking to pair with and is left alone.
 */
export async function logEnded(db: DbOrTx, job: string, state: "done" | "failed", reason: string | null): Promise<void> {
  const [asked] = await db.select({ actorIdentityId: auditLog.actorIdentityId, action: auditLog.action, entityId: auditLog.entityId, after: auditLog.after }).from(auditLog).where(eq(auditLog.id, askedEntryId(job))).limit(1);
  if (!asked) return;
  const entry = endedEntry(job, asked, state, reason);
  if (entry === null) return;
  await db.insert(auditLog).values({ ...entry, entityType: "server" }).onConflictDoNothing();
}
