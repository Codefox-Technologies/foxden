import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { getObject } from "@/lib/storage";
import type { SealedArtifact } from "@/lib/suite/notify";
import { latestRevision } from "./verify";

/**
 * The copy of a signed document a peer is handed (Library's filing, Fennec's `document.completed`). The seal makes
 * revision 1; the trusted timestamp adds revision 2 a moment later (`seal.timestamp`, ./pipeline.ts). A job that
 * hands the document on checks back every two minutes while that timestamp is still coming, as the completion email
 * does, and then hands on the latest revision: the copy Corsac's verify page calls current.
 */

export const TIMESTAMP_RECHECK_MS = 2 * 60_000;

/** Is this document's trusted timestamp still on its way? Its job has not ended, either way. */
export async function timestampComing(dbx: DbOrTx, documentId: string): Promise<boolean> {
  const [job] = await dbx
    .select({ status: jobOutbox.status })
    .from(jobOutbox)
    .where(eq(jobOutbox.idempotencyKey, `seal.ts:${documentId}`))
    .limit(1);
  return job !== undefined && job.status !== "done" && job.status !== "dead";
}

/** The latest revision, or null when there is none. `given` is reused when it still is the latest, so its bytes are not read again. */
export async function finalArtifact(dbx: DbOrTx, documentId: string, given?: SealedArtifact): Promise<SealedArtifact | null> {
  const revision = await latestRevision(dbx, documentId);
  if (!revision) return null;
  if (given && revision.id === given.artifactId) return given;
  return { artifactId: revision.id, sha256: revision.sha256, bytes: (await getObject(revision.fileKey)).length };
}
