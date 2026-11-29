/**
 * For comments' integration tests: the notice fan-outs a test's comments queued and never ran, marked done
 * when the file ends, so another file that counts the notice lane's backlog (lib/outbox/notices.int.test.ts)
 * starts from what it left, as it would in a database of its own.
 */
import { and, inArray, like, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";

export async function settleNotices(organisationIds: string[]): Promise<void> {
  if (organisationIds.length === 0) return;
  await getDb()
    .update(jobOutbox)
    .set({ status: "done" })
    .where(and(like(jobOutbox.kind, "library.deliver.notice.%"), inArray(jobOutbox.status, ["pending", "failed"]), inArray(sql`${jobOutbox.payload} ->> 'organisationId'`, organisationIds)));
}
