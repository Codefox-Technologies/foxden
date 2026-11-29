import { asc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";

/** All audit rows for a document, ordered by seq. Test assertions only. */
export async function listEvents(dbx: DbOrTx, documentId: string) {
  return dbx
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.documentId, documentId))
    .orderBy(asc(auditEvents.seq));
}
