import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditLog } from "@/db/schema";
import { endedAction } from "./ops";

/**
 * Two entries tied by the job's id: that it was asked for, and how it ended. The ids are made from the job's,
 * so a second write of the end changes nothing.
 */
export const askedEntryId = (job: string) => `aud_job_${job}`;
export const endedEntryId = (job: string) => `aud_job_${job}_end`;

interface AskedEntry { actorIdentityId: string | null; action: string; entityId: string; after: Record<string, unknown> | null }
interface EndedEntry extends AskedEntry { id: string }

/** Secrets are already replaced by the word "set". Null for an asking not written under a `..._requested` key. */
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

export async function logAsked(db: DbOrTx, job: string, entry: AskedEntry): Promise<void> {
  await db.insert(auditLog).values({ id: askedEntryId(job), actorIdentityId: entry.actorIdentityId, action: entry.action, entityType: "server", entityId: entry.entityId, after: entry.after }).onConflictDoNothing();
}

/** A job nobody asked for from this console has no asking to pair with and is left alone. */
export async function logEnded(db: DbOrTx, job: string, state: "done" | "failed", reason: string | null): Promise<void> {
  const [asked] = await db.select({ actorIdentityId: auditLog.actorIdentityId, action: auditLog.action, entityId: auditLog.entityId, after: auditLog.after }).from(auditLog).where(eq(auditLog.id, askedEntryId(job))).limit(1);
  if (!asked) return;
  const entry = endedEntry(job, asked, state, reason);
  if (entry === null) return;
  await db.insert(auditLog).values({ ...entry, entityType: "server" }).onConflictDoNothing();
}
