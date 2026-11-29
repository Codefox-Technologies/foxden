/**
 * Short-lived, single-use transfer links (design §12 "Files"): a file over the 10 MB an MCP body
 * carries inline travels by a link instead. `save_page` and `read_page` mint one; the client
 * PUTs the bytes to an upload link, or GETs a download link, once. An interactive page's download link is its
 * version's folder, as a zip (lib/artifacts/download.ts).
 *
 * A link is bound to the person, the page and the version, and to one direction. The token is 32
 * random bytes; the row holds only its SHA-256 (§16.3), so a database read never yields a working link.
 * Using a link stamps `used_at` in the same statement that checks it is unused and unexpired, so two
 * requests racing for one link cannot both have it. The right is decided when the link is minted and
 * again when it is used: someone who lost access in between gets a 404, as for a missing page.
 *
 * An upload link keeps what the `save_page` call that minted it said (0029): its session and note, the
 * commit the bytes were built from, and which cut of an item they are. The version the bytes become is
 * made with all of it, as a save made in the call would be.
 *
 * §16.4: an agent identity never reads a version that is credential-flagged, and a file not yet
 * scanned, or not scannable, is flagged until it is scanned or released, so no download link is minted
 * for one. An upload link follows §8.3: only where that person's AI writes directly.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { pages, transferLinks, users, versions, type TransferDirection, type UntrustedSource } from "@/lib/db/schema";
import { artifactSettings, env } from "@/lib/config/env";
import { heldFromAgents, readableArtifactFolder, type ArtifactFolder } from "@/lib/artifacts/download";
import { recordCut, saveArtifact, type ArtifactRefusal, type CutInput } from "@/lib/artifacts/write";
import { unpackArtifact, type UnpackRefusal } from "@/lib/artifacts/zip";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { mirroredRefusal } from "@/lib/mirror/source";
import { aiReadOnly, aiWriteRefused, pageAccess, type Actor } from "@/lib/write/access";
import { markUntrusted } from "@/lib/write/untrusted";
import { readableFileVersion, type ServableBlob } from "./read";
import { uploadFileVersion, type Deps, type FileUploaded, type UploadRefusal } from "./upload";
import { spaceRightIncludes } from "@codefox/shared/access";

/** How long a link works once minted: long enough to start a transfer, too short to be worth stealing. */
export const TRANSFER_TTL_MS = 10 * 60 * 1000;

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export type MintRefusal = { ok: false; reason: "not-found" | "forbidden" | "mirrored" | "not-a-file" | "proposals-only" | "flagged"; message: string };
export interface Minted {
  ok: true;
  url: string;
  expiresAt: Date;
}

const NOT_FOUND: MintRefusal = { ok: false, reason: "not-found", message: "There is no page or version with that id that you can open." };

export interface MintInput {
  actor: Actor;
  organisationId: string;
  pageId: string;
}

/** A link to download one version of a file page, or of an interactive page (its folder, as a zip). */
export async function mintDownload(db: Db, input: MintInput & { version: number }, now = new Date()): Promise<Minted | MintRefusal> {
  const access = await pageAccess(db, input);
  if (!access) return NOT_FOUND;
  if (access.page.kind === "doc") return { ok: false, reason: "not-a-file", message: "This page is not a file: read its text instead." };
  const [v] = await db
    .select({ blobHash: versions.blobHash, flagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.pageId, input.pageId), eq(versions.organisationId, input.organisationId), eq(versions.number, input.version)));
  if (!v?.blobHash) return NOT_FOUND;
  if (input.actor.kind === "agent" && v.flagged) {
    return {
      ok: false,
      reason: "flagged",
      message: "This version may hold a credential, or has not been scanned for one, so an agent cannot read it until it is scanned clean or a manager releases it.",
    };
  }
  return mint(db, { ...input, direction: "download", version: input.version, fileName: null }, now);
}

/** What the call that minted an upload link said, for the version its bytes become. */
export interface UploadSaid {
  mcpSessionId?: string | null;
  note?: string | null;
  sourceCommit?: string | null;
  cut?: CutInput | null;
  /** Where the bytes' text came from, when from outside (lib/write/untrusted.ts, 0050). */
  untrusted?: UntrustedSource | null;
}

/** A link to upload the next version of a file page, replacing `baseVersion` (null: the page has none yet). */
export async function mintUpload(db: Db, input: MintInput & { baseVersion: number | null; fileName: string | null; said?: UploadSaid }, now = new Date()): Promise<Minted | MintRefusal> {
  const access = await pageAccess(db, input);
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  const readOnly = aiReadOnly(access.space, input.actor.id);
  if (readOnly) return readOnly;
  if (!spaceRightIncludes(access.right, "edit")) return { ok: false, reason: "forbidden", message: "You can read this page but not edit it." };
  // An artifact's page takes its zip (or one HTML file) the same way (§10).
  if (access.page.kind === "doc") return { ok: false, reason: "not-a-file", message: "This page is a doc; a file goes on a file page, and an interactive page's zip on an interactive page." };
  const refused = aiWriteRefused(access.space, input.actor.id, { ok: false, reason: "proposals-only", message: "An AI writes directly only in its person's own space, or where the space's managers allow it." } as const);
  if (refused) return refused;
  return mint(db, { ...input, direction: "upload", version: input.baseVersion, fileName: input.fileName, said: input.said }, now);
}

async function mint(
  db: Db,
  link: MintInput & { direction: TransferDirection; version: number | null; fileName: string | null; said?: UploadSaid },
  now: Date,
): Promise<Minted> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + TRANSFER_TTL_MS);
  await db.insert(transferLinks).values({
    id: digest(token),
    organisationId: link.organisationId,
    userId: link.actor.id,
    pageId: link.pageId,
    direction: link.direction,
    version: link.version,
    fileName: link.fileName,
    mcpSessionId: link.said?.mcpSessionId ?? null,
    note: link.said?.note ?? null,
    sourceCommit: link.said?.sourceCommit ?? null,
    cut: link.said?.cut?.cut ?? null,
    audience: link.said?.cut?.audience?.trim() || null,
    otherCutPageId: link.said?.cut?.otherCutPageId ?? null,
    untrustedSource: link.said?.untrusted ?? null,
    expiresAt,
  });
  return { ok: true, url: `${env().BASE_URL.replace(/\/+$/, "")}/api/transfer/${token}`, expiresAt };
}

export interface UsedLink {
  organisationId: string;
  actor: Actor;
  /** The same person, as the reading side's queries take them. */
  viewer: Viewer;
  pageId: string;
  version: number | null;
  fileName: string | null;
  said: UploadSaid;
}

/**
 * Spends a link: the one use, or null for a token that is unknown, used, expired, of the other
 * direction, or whose person is no longer active. The caller re-decides the right with `actor`.
 */
export async function useTransfer(db: Db, token: string, direction: TransferDirection, now = new Date()): Promise<UsedLink | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [link] = await db
    .update(transferLinks)
    .set({ usedAt: now })
    .where(and(eq(transferLinks.id, digest(token)), isNull(transferLinks.usedAt), gt(transferLinks.expiresAt, now), eq(transferLinks.direction, direction)))
    .returning();
  if (!link) return null;
  const [user] = await db
    .select({ kind: users.kind, role: users.role })
    .from(users)
    .where(and(eq(users.id, link.userId), eq(users.organisationId, link.organisationId), isNull(users.deactivatedAt)));
  if (!user) return null;
  return {
    organisationId: link.organisationId,
    actor: { id: link.userId, kind: user.kind },
    viewer: { id: link.userId, organisationId: link.organisationId, role: user.role },
    pageId: link.pageId,
    version: link.version,
    fileName: link.fileName,
    said: {
      mcpSessionId: link.mcpSessionId,
      note: link.note,
      sourceCommit: link.sourceCommit,
      cut: link.cut || link.audience || link.otherCutPageId ? { cut: link.cut, audience: link.audience, otherCutPageId: link.otherCutPageId } : null,
      untrusted: link.untrustedSource,
    },
  };
}

/**
 * A download link's file, or an interactive page's folder, decided again now: readable, live, and (for an agent)
 * not flagged. Null otherwise.
 */
export async function downloadByLink(db: Db, token: string): Promise<ServableBlob | { folder: ArtifactFolder } | null> {
  const link = await useTransfer(db, token, "download");
  if (!link || link.version === null) return null;
  const [page] = await db.select({ kind: pages.kind }).from(pages).where(and(eq(pages.id, link.pageId), eq(pages.organisationId, link.organisationId)));
  if (page?.kind === "artifact") {
    const folder = await readableArtifactFolder(db, link.viewer, link.pageId, link.version);
    return !folder || (link.actor.kind === "agent" && heldFromAgents(folder)) ? null : { folder };
  }
  const blob = await readableFileVersion(db, link.viewer, link.pageId, link.version);
  if (!blob || (link.actor.kind === "agent" && blob.credentialFlagged)) return null;
  return blob;
}

/**
 * An upload link's bytes, as the next version of its page against its base, with what the minting call
 * said: the right is decided again here, and so is the other cut's page. On an artifact's page they are
 * its zip, or one HTML file (lib/artifacts/write.ts).
 */
export async function uploadByLink(db: Db, token: string, body: AsyncIterable<Uint8Array>, deps: Deps = {}): Promise<FileUploaded | UploadRefusal | ArtifactLanded | null> {
  const link = await useTransfer(db, token, "upload");
  if (!link) return null;
  const [page] = await db.select({ kind: pages.kind }).from(pages).where(and(eq(pages.id, link.pageId), eq(pages.organisationId, link.organisationId)));
  if (page?.kind === "artifact") return artifactByLink(db, link, body, deps);
  const { cut, untrusted, ...said } = link.said;
  if (cut?.otherCutPageId) {
    const other = await getPage(db, link.viewer, cut.otherCutPageId);
    if (!other || other.trashedAt) return { ok: false, reason: "not-found", message: "There is no page with the other cut's id that you can open." };
  }
  return uploadFileVersion(
    {
      actor: link.actor,
      organisationId: link.organisationId,
      pageId: link.pageId,
      fileName: link.fileName,
      body,
      baseVersion: link.version,
      channel: "mcp",
      ...said,
      // The cut and the outside-text mark are written with the version, in its transaction; bytes the latest version holds
      // already make none ("unchanged"), so nothing is written for them.
      inTransaction:
        cut || untrusted
          ? async (tx, done) => {
              if (done.unchanged) return;
              const at = { organisationId: link.organisationId, pageId: done.pageId, version: done.version };
              if (cut) await recordCut(tx, at, cut);
              if (untrusted) await markUntrusted(tx, at, untrusted);
            }
          : undefined,
    },
    { db, ...deps },
  );
}

export type ArtifactLanded = { ok: true; pageId: string; version: number } | ArtifactRefusal | UnpackRefusal;

async function artifactByLink(db: Db, link: UsedLink, body: AsyncIterable<Uint8Array>, deps: Deps): Promise<ArtifactLanded> {
  const limits = artifactSettings();
  const parts: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.length;
    if (total > limits.maxBytes) return { ok: false, reason: "too-large", message: `An interactive page holds at most ${Math.floor(limits.maxBytes / (1024 * 1024))} MB.` };
    parts.push(Buffer.from(chunk));
  }
  const unpacked = await unpackArtifact(Buffer.concat(parts), limits);
  if ("ok" in unpacked) return unpacked;
  const { untrusted, ...said } = link.said;
  const saved = await saveArtifact(
    { actor: link.actor, viewer: link.viewer, target: { pageId: link.pageId, baseVersion: link.version }, html: unpacked.html, files: unpacked.files, whole: unpacked.whole, channel: "mcp", ...said },
    { db, store: deps.store },
  );
  // An artifact the latest version holds already makes no version ("unchanged"), so nothing is marked.
  if (saved.ok && untrusted && !saved.unchanged) await markUntrusted(db, { organisationId: link.organisationId, pageId: saved.pageId, version: saved.version }, untrusted);
  return saved.ok ? { ok: true, pageId: saved.pageId, version: saved.version } : saved;
}

/** Links past their expiry, used or not: nothing can use them, so they go (the sweeper's pass). */
export async function deleteExpiredTransfers(db: Db): Promise<number> {
  const gone = await db.delete(transferLinks).where(sql`${transferLinks.expiresAt} < now() - interval '1 day'`).returning({ id: transferLinks.id });
  return gone.length;
}
