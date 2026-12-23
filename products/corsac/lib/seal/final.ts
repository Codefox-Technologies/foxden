import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { getObject } from "@/lib/storage";
import type { SealedArtifact } from "@/lib/suite/notify";
import { latestRevision } from "./verify";

/**
 * The trusted timestamp adds revision 2 a moment after the seal, so a job that hands the document on checks
 * back until it lands and then hands on the latest revision.
 */

export const TIMESTAMP_RECHECK_MS = 2 * 60_000;

/** Its job has not ended, either way. */
export async function timestampComing(dbx: DbOrTx, documentId: string): Promise<boolean> {
  const [job] = await dbx
    .select({ status: jobOutbox.status })
    .from(jobOutbox)
    .where(eq(jobOutbox.idempotencyKey, `seal.ts:${documentId}`))
    .limit(1);
  return job !== undefined && job.status !== "done" && job.status !== "dead";
}

/** Null when there is none. `given` is reused when it still is the latest, so its bytes are not read again. */
export async function finalArtifact(dbx: DbOrTx, documentId: string, given?: SealedArtifact): Promise<SealedArtifact | null> {
  const revision = await latestRevision(dbx, documentId);
  if (!revision) return null;
  if (given && revision.id === given.artifactId) return given;
  return { artifactId: revision.id, sha256: revision.sha256, bytes: (await getObject(revision.fileKey)).length };
}
