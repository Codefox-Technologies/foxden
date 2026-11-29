import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { files } from "@/lib/db/schema";
import { servable } from "@/lib/files/signed-url";

export interface ResponseFileView {
  fileId: string;
  name: string;
  size: number;
  /** Purged or retention passed — the row survives as tombstone metadata (§10's `{ expired: true, name, size }`). */
  expired: boolean;
  /** Task 7's predicate: not purged, retention not passed, scan clean/skipped. */
  servable: boolean;
  /** Server-internal (email attachments read it) — storage keys NEVER serialize to a client. */
  storageKey: string;
}

/**
 * Every file row of a response, keyed by fieldId, with `expired`/`servable`
 * derived at read time. Shared by rights, admin, email and CSV surfaces.
 */
export async function filesForResponse(responseId: string, now: Date = new Date()): Promise<Map<string, ResponseFileView[]>> {
  const rows = await db.select().from(files).where(eq(files.responseId, responseId)).orderBy(asc(files.createdAt));
  const byField = new Map<string, ResponseFileView[]>();
  for (const f of rows) {
    const expired = f.purgedAt !== null || (f.retentionAt !== null && f.retentionAt.getTime() <= now.getTime());
    const view: ResponseFileView = { fileId: f.id, name: f.name, size: f.size, expired, servable: servable(f, now), storageKey: f.storageKey };
    const list = byField.get(f.fieldId);
    if (list) list.push(view);
    else byField.set(f.fieldId, [view]);
  }
  return byField;
}
