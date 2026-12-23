import { and, eq, lt } from "drizzle-orm";
import { writeAudit } from "@/lib/audit/write";
import { db, type DbOrTx } from "@/lib/db/client";
import { responses } from "@/lib/db/schema";
import { eraseResponses, purgeBytes } from "@/lib/retention/sweep";
import { enqueueChainOnBoot, enqueueNextRun } from "./service";

const DAY_MS = 24 * 60 * 60 * 1_000;

export async function enqueuePurgeTestOnBoot(
  dbx: DbOrTx = db,
  now = new Date(),
): Promise<void> {
  await enqueueChainOnBoot(dbx, "maintenance.purge_test", `maintenance.purge_test:boot:${now.toISOString().slice(0, 10)}`);
}

export async function purgeTestResponses(
  jobId: string,
  now = new Date(),
): Promise<number> {
  await enqueueNextRun(db, "maintenance.purge_test", jobId, new Date(now.getTime() + DAY_MS));
  const { count, keys } = await db.transaction(async (tx) => {
    const cutoff = new Date(now.getTime() - DAY_MS);
    const { count, keys } = await eraseResponses(tx, and(eq(responses.testMode, true), lt(responses.startedAt, cutoff))!, "test_purge", now, null);

    if (count > 0) {
      await writeAudit(tx, {
        actor: { type: "system" },
        action: "system.purge_test",
        meta: { purged: count },
      });
    }
    return { count, keys };
  });
  await purgeBytes(keys, true);
  return count;
}
