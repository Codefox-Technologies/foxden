/**
 * What the write path tells the rest of the world, through the suite's job outbox
 * (`packages/shared/src/jobs/outbox.ts`, table `job_outbox`): each event is enqueued in the
 * transaction that causes it, so it is delivered after that commits and never for a write that
 * rolled back (§6.5 point 3). Payloads carry ids and numbers, never page text: a purge must be
 * able to remove text without chasing it through the queue.
 */
import { createJobOutbox } from "@codefox/shared/jobs/outbox.ts";
import type { DbOrTx } from "@/lib/db/client";
import { jobOutbox } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type WriteEvent =
  /** A page has a new version: `{ organisationId, pageId, versionId, version, channel, authorIds, mcpSessionId }`. */
  | "library.version.created"
  /** An outside write clashed with live edits: `{ organisationId, pageId, incomingVersion, clashIds }`. */
  | "library.clash.opened"
  /** A save or a session end was refused while the page is in clash; its editors are to be told. */
  | "library.clash.unsaved"
  /** A version holds credential-shaped text (§16.4): its authors and the space's managers are told where. */
  | "library.credential.flagged";

export const writeOutbox = createJobOutbox<DbOrTx, WriteEvent, typeof jobOutbox>({ table: jobOutbox, newJobId: () => newId("job") });

export function emit(tx: DbOrTx, kind: WriteEvent, payload: Record<string, unknown>, idempotencyKey?: string): Promise<string | null> {
  return writeOutbox.enqueueJob(tx, kind, payload, idempotencyKey ? { idempotencyKey } : {});
}
