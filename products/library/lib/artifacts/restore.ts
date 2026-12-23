/**
 * The earlier version's entry and files become the page's next version, on channel `restore`, in the
 * caller's transaction under the page lock, from bytes already in the store. It is scanned for credentials
 * again (flagged, never refused). A sandbox flag a reader's browser raised is not carried: the extractor
 * and the next reader decide that afresh.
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
