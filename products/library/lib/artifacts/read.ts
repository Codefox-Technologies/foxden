/**
 * An artifact's version as stored (design §10): its HTML entry's blob, its assets and what the save read
 * from it. Nothing here decides access: every caller has found the page readable first (`getPage`), or
 * holds a token whose audience was decided (frame-token.ts), and looks the version up within that page
 * and organisation.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { artifactAssets, artifactMeta, blobs, versionCuts, versions, type ArtifactSection, type DroppedReference, type SandboxFlag } from "@/lib/db/schema";
import type { BlobStore } from "@/lib/files/store";
import { keptType } from "./parse";
import type { ServedAsset } from "./inline";

export interface ArtifactVersion {
  id: string;
  organisationId: string;
  pageId: string;
  number: number;
  entryHash: string;
  entrySize: number;
  credentialFlagged: boolean;
  sourceCommit: string | null;
  assets: ServedAsset[];
  sections: ArtifactSection[];
  readerFields: string[];
  dropped: DroppedReference[];
  sandboxFlag: SandboxFlag | null;
  cut: { cut: string | null; audience: string | null; otherCutPageId: string | null } | null;
}

/** A version of the page by number, by id, or its latest; null when there is none, or it holds no artifact. */
export async function artifactVersion(db: DbOrTx, at: { organisationId: string; pageId: string }, which: number | "latest" | { id: string }): Promise<ArtifactVersion | null> {
  const where = [eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId)];
  if (typeof which === "number") where.push(eq(versions.number, which));
  else if (which !== "latest") where.push(eq(versions.id, which.id));
  const [v] = await db
    .select({
      id: versions.id,
      number: versions.number,
      blobHash: versions.blobHash,
      size: blobs.size,
      credentialFlagged: versions.credentialFlagged,
      sourceCommit: versions.sourceCommit,
      sections: artifactMeta.sections,
      readerFields: artifactMeta.readerFields,
      dropped: artifactMeta.dropped,
      sandboxFlag: artifactMeta.sandboxFlag,
      cut: versionCuts.cut,
      audience: versionCuts.audience,
      otherCutPageId: versionCuts.otherCutPageId,
      hasCut: versionCuts.versionId,
    })
    .from(versions)
    .innerJoin(blobs, eq(blobs.hash, versions.blobHash))
    .leftJoin(artifactMeta, eq(artifactMeta.versionId, versions.id))
    .leftJoin(versionCuts, eq(versionCuts.versionId, versions.id))
    .where(and(...where))
    .orderBy(desc(versions.number))
    .limit(1);
  if (!v?.blobHash) return null;
  const assets = await db
    .select({ path: artifactAssets.path, hash: artifactAssets.blobHash, contentType: artifactAssets.contentType, size: artifactAssets.size })
    .from(artifactAssets)
    .where(and(eq(artifactAssets.organisationId, at.organisationId), eq(artifactAssets.versionId, v.id)))
    .orderBy(artifactAssets.path);
  return {
    id: v.id,
    organisationId: at.organisationId,
    pageId: at.pageId,
    number: v.number,
    entryHash: v.blobHash,
    entrySize: v.size,
    credentialFlagged: v.credentialFlagged,
    sourceCommit: v.sourceCommit,
    assets: assets.map((a) => ({ ...a, category: keptType(a.path).category })),
    sections: v.sections ?? [],
    readerFields: v.readerFields ?? [],
    dropped: v.dropped ?? [],
    sandboxFlag: v.sandboxFlag ?? null,
    cut: v.hasCut ? { cut: v.cut, audience: v.audience, otherCutPageId: v.otherCutPageId } : null,
  };
}

/** The type each stored file's bytes were given as they were stored (lib/files/blobs.ts), by hash: what a file is, whatever its name says. */
export async function sniffedTypes(db: DbOrTx, hashes: readonly string[]): Promise<Map<string, string>> {
  if (!hashes.length) return new Map();
  const rows = await db.select({ hash: blobs.hash, contentType: blobs.contentType }).from(blobs).where(inArray(blobs.hash, [...hashes]));
  return new Map(rows.map((r) => [r.hash, r.contentType]));
}

/** A blob's bytes, whole. Only for an artifact's HTML and the assets it writes in, which its limits bound. */
export async function readBytes(store: BlobStore, hash: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of await store.read(hash)) parts.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(parts);
}

export const readText = async (store: BlobStore, hash: string) => (await readBytes(store, hash)).toString("utf8");
