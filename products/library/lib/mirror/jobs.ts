/**
 * A mirror's run on the suite's job queue (`job_outbox`), leased by the extractor beside its file
 * jobs: asked for when a mirror is set up and by each verified webhook delivery (§5.7). The poll does
 * not queue: it runs a mirror whose remote moved straight away, in the extractor (`scheduler.ts`).
 */
import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** Run one mirror: `{ spaceId }`. */
export const MIRROR_JOB = "library.mirror.run";
export type MirrorJob = typeof MIRROR_JOB;

export const mirrorOutbox = createJobOutbox<DbOrTx, MirrorJob, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

/** Asks for a run; `why` (a delivery id, a settings change) makes it once, however often it is asked for. */
export function enqueueMirrorRun(tx: DbOrTx, input: { spaceId: string; why: string }): Promise<string | null> {
  return mirrorOutbox.enqueueJob(tx, MIRROR_JOB, { spaceId: input.spaceId }, { idempotencyKey: `${MIRROR_JOB}:${input.spaceId}:${input.why}`, maxAttempts: 3 });
}
