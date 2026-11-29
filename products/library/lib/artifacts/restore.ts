/**
 * Restoring an artifact's earlier version (design §6.4, §10; lib/ai-sessions/revert.ts): its HTML entry
 * and every file it used become the page's next version, on channel `restore`, in the caller's
 * transaction under the page lock, as `saveArtifact` would write them, but from bytes already in the
 * store: each is held and checked whole, then referred to again. It is scanned for credentials again
 * (the entry and the files a save scans, §16.4: flagged, never refused), and keeps what the save read from it
 * (sections, reader fields, dropped references), its source commit and its cut. A sandbox flag a
 * reader's browser raised is not carried: the extractor and the next reader decide that afresh.
 */
import { findCredentials, type CredentialHit } from "@codefox/shared/files/credentials.ts";
import type { Tx } from "@/lib/db/client";
import { artifactAssets, artifactMeta } from "@/lib/db/schema";
import { holdBlob, referenceFromVersion } from "@/lib/files/blobs";
import { copyCut, PurgedError } from "@/lib/files/restore";
import type { BlobStore } from "@/lib/files/store";
import { insertVersion } from "@/lib/write/versions";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import { scansAsText, scanText } from "./parse";
import { artifactVersion, readBytes, readText } from "./read";

export async function restoreArtifactVersion(
  tx: Tx,
  store: BlobStore,
  input: { organisationId: string; pageId: string; actorId: string; from: { number: number }; note: string },
): Promise<{ id: string; number: number }> {
  const at = { organisationId: input.organisationId, pageId: input.pageId };
  const from = await artifactVersion(tx, at, input.from.number);
  if (!from) throw new PurgedError(input.from.number);
  await holdBlob(tx, store, { hash: from.entryHash, size: from.entrySize });
  const hits: CredentialHit[] = [...findCredentials(await readText(store, from.entryHash))];
  for (const a of from.assets) {
    await holdBlob(tx, store, { hash: a.hash, size: a.size });
    if (a.size <= EXTRACT_MAX_BYTES && scansAsText(a.category, a.contentType)) hits.push(...findCredentials(scanText(await readBytes(store, a.hash))));
  }
  const made = await insertVersion(tx, {
    ...at,
    artifact: { hash: from.entryHash, hits },
    authorIds: [input.actorId],
    channel: "restore",
    note: input.note,
    kept: from.sourceCommit ? { sourceCommit: from.sourceCommit } : undefined,
  });
  for (const a of from.assets) {
    await tx.insert(artifactAssets).values({ organisationId: input.organisationId, versionId: made.id, path: a.path, blobHash: a.hash, contentType: a.contentType, size: a.size });
    await referenceFromVersion(tx, { organisationId: input.organisationId, versionId: made.id, hash: a.hash });
  }
  await tx.insert(artifactMeta).values({ organisationId: input.organisationId, versionId: made.id, sections: from.sections, readerFields: from.readerFields, dropped: from.dropped });
  await copyCut(tx, input.organisationId, from.id, made.id);
  return { id: made.id, number: made.number };
}
