import { db } from "@/db/client";
import { enqueueJob } from "@/modules/jobs/service";

/** About 46 a minute, under Lusha Pro's 50/min ceiling. */
const STAGGER_MS = 1300;
/** So one click cannot queue thousands of paid calls. */
const MAX_BULK = 200;

interface BulkEnrichResult {
  queued: number;
  duplicates: number; // already queued today (idempotency)
  capped: boolean;
}

/**
 * Staggered to stay under Lusha's rate limit without blocking the request. Once per contact per day, so a
 * second click does not queue twice. The credits (about 7 a matched contact) are spent as the jobs run.
 */
export async function bulkEnrichContacts(input: {
  contactIds: string[];
  actorUserId: string;
}): Promise<BulkEnrichResult> {
  const unique = [...new Set(input.contactIds)].filter(Boolean);
  const ids = unique.slice(0, MAX_BULK);
  const day = new Date().toISOString().slice(0, 10);
  const now = Date.now();

  let queued = 0;
  let duplicates = 0;
  await db.transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) {
      const jobId = await enqueueJob(
        tx,
        "lusha.enrich_contact",
        { contactId: ids[i], actorUserId: input.actorUserId },
        {
          runAt: new Date(now + i * STAGGER_MS),
          idempotencyKey: `lusha-enrich:${ids[i]}:${day}`,
        },
      );
      if (jobId) queued++;
      else duplicates++;
    }
  });

  return { queued, duplicates, capped: unique.length > MAX_BULK };
}
