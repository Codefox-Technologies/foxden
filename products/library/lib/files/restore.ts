/**
 * Restoring a file's earlier version (design §6.4: an AI session reverted across every page it touched,
 * files included; lib/ai-sessions/revert.ts): its bytes become the page's next version, on channel
 * `restore`, in the caller's transaction under the page lock. Nothing is copied: the bytes are already in
 * the store under the earlier version's reference, so the new version refers to the same hash, held and
 * checked whole first (§15.3 rule 1), and counts nothing more against the space's quota (a space holds a
 * file once). A version whose bytes were purged has none to restore, and is refused.
 *
 * What the earlier version said of itself comes with it: its file name, the commit it was built from
 * (`source_commit`) and which cut of an item it is (`version_cuts`), so a room that adds the restored
 * version finds the same open and locked pair the generator wrote.
 */
import { eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { blobs, versionCuts } from "@/lib/db/schema";
import { insertVersion } from "@/lib/write/versions";
import { holdBlob } from "./blobs";
import type { BlobStore } from "./store";

export interface EarlierFile {
  id: string;
  number: number;
  blobHash: string | null;
  fileName: string | null;
  sourceCommit: string | null;
}

export class PurgedError extends Error {
  constructor(readonly version: number) {
    super(`Version ${version}'s file was purged, so there is nothing to go back to.`);
  }
}

/** Copies what a version said it is for (its cut, audience and other cut's page) onto a new version. */
export async function copyCut(tx: Tx, organisationId: string, fromVersionId: string, toVersionId: string): Promise<void> {
  const [cut] = await tx.select().from(versionCuts).where(eq(versionCuts.versionId, fromVersionId));
  if (!cut) return;
  await tx
    .insert(versionCuts)
    .values({ organisationId, versionId: toVersionId, cut: cut.cut, audience: cut.audience, otherCutPageId: cut.otherCutPageId })
    .onConflictDoNothing();
}

/** The earlier version's bytes as the page's next version; throws `PurgedError` when they are gone. */
export async function restoreFileVersion(
  tx: Tx,
  store: BlobStore,
  input: { organisationId: string; pageId: string; actorId: string; from: EarlierFile; note: string },
): Promise<{ id: string; number: number }> {
  const { from } = input;
  if (!from.blobHash) throw new PurgedError(from.number);
  const [blob] = await tx.select({ size: blobs.size }).from(blobs).where(eq(blobs.hash, from.blobHash));
  if (!blob) throw new PurgedError(from.number);
  await holdBlob(tx, store, { hash: from.blobHash, size: blob.size });
  const made = await insertVersion(tx, {
    organisationId: input.organisationId,
    pageId: input.pageId,
    file: { hash: from.blobHash, name: from.fileName },
    authorIds: [input.actorId],
    channel: "restore",
    note: input.note,
    kept: from.sourceCommit ? { sourceCommit: from.sourceCommit } : undefined,
  });
  await copyCut(tx, input.organisationId, from.id, made.id);
  return { id: made.id, number: made.number };
}
