/**
 * The files' jobs on the suite's queue (`packages/shared/src/jobs/outbox.ts`, table `job_outbox`):
 * one extraction per file version, enqueued by `insertVersion` in the transaction that makes the
 * version, and leased only by the extractor (`lib/files/worker.ts`), which names this kind when it
 * leases so it never takes the write path's events.
 */
import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

/** Read one file version's text and scan it (§5.4): `{ organisationId, pageId, versionId, version }`. */
export const EXTRACT_JOB = "library.file.extract";
export type FilesJob = typeof EXTRACT_JOB;
export const FILES_JOB_KINDS: readonly FilesJob[] = [EXTRACT_JOB];

export const filesOutbox = createJobOutbox<DbOrTx, FilesJob, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

export function enqueueExtraction(tx: DbOrTx, at: { organisationId: string; pageId: string; versionId: string; version: number }): Promise<string | null> {
  return filesOutbox.enqueueJob(tx, EXTRACT_JOB, at, { idempotencyKey: `${EXTRACT_JOB}:${at.versionId}` });
}
