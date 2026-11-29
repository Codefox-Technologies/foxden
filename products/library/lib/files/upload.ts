/**
 * Uploads (design §5.4, §15.3, §15.4): a file as a new page, a new copy of a file page (its next
 * version, so a proposal PDF's whole history stays on one page), and an image dropped into a doc.
 *
 * Every upload is decided before a byte is read: a page the uploader cannot read is answered exactly
 * like a missing one (§7.5), a read right is refused, a trashed page is not found, and a space already
 * at its upload quota takes nothing more (`quota.ts`). Then the bytes are stored (`storeBlob`: staged,
 * verified, placed, their row committed unreferenced), and only then does one transaction re-check the
 * right and the quota, hold the blob and write the reference with its referrer. A crash or refusal
 * between the two leaves an unreferenced blob that the sweeper removes.
 */
import path from "node:path";
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, desc, eq } from "drizzle-orm";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { withPageLock } from "@/lib/doc/log";
import { spaces, versions, type VersionChannel } from "@/lib/db/schema";
import { insertPage, lockSpace, newPagePlace } from "@/lib/pages/write";
import { mirroredRefusal } from "@/lib/mirror/source";
import { MirroredError, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { aiReadOnly, aiWriteRefused, pageAccess, spaceForAiWrite, type Actor, type PageAccess } from "@/lib/write/access";
import { insertVersion, latestVersion } from "@/lib/write/versions";
import { BlobRefused, holdBlob, referenceFromPage, storeBlob, type StoredBlob } from "./blobs";
import { refuseIfFull, refuseOverQuota, type OverQuota } from "./quota";
import { blobStore, StoreRefusal, type BlobStore } from "./store";
import { IMAGE_TYPES } from "./types";

export const maxFileBytes = () => env().LIBRARY_MAX_FILE_MB * 1024 * 1024;

/**
 * A file name for display and the download only: its last path part, with control characters and the
 * characters no file system takes replaced (after Fennec's `safeFileName`). Never a path on disk: the
 * store's key is the hash, and the download's header encodes the name (`serve.ts`).
 */
export function safeFileName(name: string | null | undefined): string | null {
  const base = path.basename(String(name ?? "").replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  return base ? base.slice(0, 200) : null;
}

export type UploadRefusal =
  | { ok: false; reason: "not-found" | "forbidden" | "mirrored" | "not-a-file" | "not-a-doc" | "proposals-only" | "too-large" | "empty" | "hash-mismatch" | "not-an-image"; message: string }
  | { ok: false; reason: "stale-base"; currentVersion: number | null; message: string }
  | OverQuota;

export interface FileUploaded {
  ok: true;
  pageId: string;
  version: number;
  hash: string;
  size: number;
  contentType: string;
  /** An AI save of the very file the latest version holds (MCP's "unchanged"): no version made, `version` is that one. */
  unchanged?: true;
  credentialFlagged?: boolean;
}

const NOT_FOUND: UploadRefusal = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const FORBIDDEN: UploadRefusal = { ok: false, reason: "forbidden", message: "You can read this page but not edit it. A manager of its space can give you the edit right." };

export interface Deps {
  db?: Db;
  store?: BlobStore;
  maxBytes?: number;
}

const deps = (d: Deps) => ({ db: d.db ?? getDb(), store: d.store ?? blobStore(), maxBytes: d.maxBytes ?? maxFileBytes() });

/** The store's refusals of the bytes themselves, as the uploader reads them. */
async function store(d: ReturnType<typeof deps>, body: AsyncIterable<Uint8Array>, opts: { expectHash?: string; accept?: (t: string) => string | null }): Promise<StoredBlob | UploadRefusal> {
  try {
    return await storeBlob(d.db, d.store, body, { maxBytes: d.maxBytes, ...opts });
  } catch (e) {
    if (e instanceof StoreRefusal) return { ok: false, reason: e.reason, message: e.message };
    if (e instanceof BlobRefused) return { ok: false, reason: "not-an-image", message: e.message };
    throw e;
  }
}

/** The checks every write to an existing page makes, before the bytes and again under the lock. */
function refuseWrite(access: PageAccess | null, actor: Actor, channel: VersionChannel, kind: "file" | "doc"): UploadRefusal | null {
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  const readOnly = channel === "mcp" ? aiReadOnly(access.space, actor.id) : null;
  if (readOnly) return readOnly;
  if (!spaceRightIncludes(access.right, "edit")) return FORBIDDEN;
  if (access.page.kind !== kind) {
    return kind === "file"
      ? { ok: false, reason: "not-a-file", message: "This page is a doc or an interactive page; upload a file as a page of its own." }
      : { ok: false, reason: "not-a-doc", message: "Images go into a doc; this page is a file or an interactive page." };
  }
  return channel === "mcp" ? aiWriteRefused(access.space, actor.id, PROPOSALS_ONLY) : null;
}

/** Run in the upload's own transaction once its version is made (MCP's idempotency receipt): a throw rolls the upload back. */
export type InTransaction = (tx: Tx, done: FileUploaded) => Promise<void>;

export interface NewFilePage {
  actor: Viewer & { kind: "person" | "agent" };
  spaceId: string;
  parentId?: string | null;
  fileName: string | null;
  /** The page's title; the file's name when left out. */
  title?: string | null;
  /** The new page's key in its space (0047); a live page with it already refuses the upload (`KeyTakenError`). */
  pageKey?: string | null;
  body: AsyncIterable<Uint8Array>;
  /** `mcp` holds the upload to §8.3: only where the actor's AI writes directly. `render`: a PDF the renderer made (lib/render/jobs.ts). */
  channel?: "editor" | "mcp" | "render";
  mcpSessionId?: string | null;
  note?: string | null;
  /** The git commit the file was built from (provenance, §10), when the uploader says. */
  sourceCommit?: string | null;
  inTransaction?: InTransaction;
}

const PROPOSALS_ONLY: UploadRefusal = {
  ok: false,
  reason: "proposals-only",
  message: "An AI writes directly only in its person's own space, or where the space's managers allow it.",
};

/** §8.3 for a page not made yet: the space it goes in, as `aiWriteRefused` reads one. */
async function aiWriteRefusedInSpace(db: DbOrTx, actorId: string, spaceId: string): Promise<UploadRefusal | null> {
  const space = await spaceForAiWrite(db, spaceId);
  return space ? aiWriteRefused(space, actorId, PROPOSALS_ONLY) : PROPOSALS_ONLY;
}

/**
 * A file as a new page (kind `file`) at the end of its parent's children, its upload as version 1:
 * from the editor, or from MCP's `save_page` (channel `mcp`, under §8.3). A file too large for an MCP
 * body goes up through a transfer link to a page made for it instead (`lib/mcp/save.ts`).
 */
export async function uploadFilePage(input: NewFilePage, d: Deps = {}): Promise<FileUploaded | UploadRefusal> {
  const dd = deps(d);
  const channel = input.channel ?? "editor";
  const fileName = safeFileName(input.fileName);
  const check = async (db: DbOrTx, title: string) => {
    let place: Awaited<ReturnType<typeof newPagePlace>>;
    try {
      place = await newPagePlace(db, input.actor, { spaceId: input.spaceId, parentId: input.parentId, title });
    } catch (e) {
      if (e instanceof NotFoundError) return NOT_FOUND;
      if (e instanceof MirroredError) return { ok: false as const, reason: "mirrored" as const, message: e.message };
      const space = channel === "mcp" ? await spaceForAiWrite(db, input.spaceId) : null;
      return (space && aiReadOnly(space, input.actor.id)) || FORBIDDEN;
    }
    const refused = channel === "mcp" ? await aiWriteRefusedInSpace(db, input.actor.id, input.spaceId) : null;
    if (refused) return refused;
    return place;
  };
  const place = await check(dd.db, input.title?.trim() || fileName || "Untitled file");
  if ("ok" in place) return place;
  const full = await refuseIfFull(dd.db, input.spaceId);
  if (full) return full;
  const blob = await store(dd, input.body, {});
  if ("ok" in blob) return blob;
  // A page nobody else can see until this commits has no other writer: the page lock is for pages that exist.
  return dd.db.transaction(async (tx) => {
    const again = await check(tx, place.title);
    if ("ok" in again) return again;
    // The space's tree lock before its quota lock, the order every new page takes them in (an artifact, a template
    // copy): `insertPage` would take it after, and an artifact made in the space at the same moment deadlocked.
    await lockSpace(tx, input.spaceId);
    const over = await refuseOverQuota(tx, input.spaceId, blob);
    if (over) return over;
    const pageId = await insertPage(tx, { organisationId: input.actor.organisationId, ...place, kind: "file", key: input.pageKey ?? null });
    await holdBlob(tx, dd.store, blob);
    const { number } = await insertVersion(tx, {
      organisationId: input.actor.organisationId,
      pageId,
      file: { hash: blob.hash, name: fileName },
      authorIds: [input.actor.id],
      channel,
      mcpSessionId: input.mcpSessionId ?? null,
      note: input.note ?? null,
      kept: input.sourceCommit ? { sourceCommit: input.sourceCommit } : undefined,
    });
    const done = { ok: true as const, pageId, version: number, ...blob };
    await input.inTransaction?.(tx, done);
    return done;
  });
}

export interface NewFileVersion {
  actor: Actor;
  organisationId: string;
  pageId: string;
  fileName: string | null;
  body: AsyncIterable<Uint8Array>;
  /** When given, the version the uploader replaces: a newer one refuses the upload (§6.5 point 2, §12). */
  baseVersion?: number | null;
  /** The bytes' SHA-256 when the sender knows it: any other bytes are refused. */
  expectHash?: string;
  channel?: VersionChannel;
  mcpSessionId?: string | null;
  note?: string | null;
  /** The git commit the file was built from (provenance, §10), when the uploader says. */
  sourceCommit?: string | null;
  inTransaction?: InTransaction;
}

/** A new copy of a file page: its next version, under the page lock. */
export async function uploadFileVersion(input: NewFileVersion, d: Deps = {}): Promise<FileUploaded | UploadRefusal> {
  const dd = deps(d);
  const channel = input.channel ?? "editor";
  const access = await pageAccess(dd.db, input);
  const early = refuseWrite(access, input.actor, channel, "file") ?? (await refuseIfFull(dd.db, access!.page.spaceId));
  if (early) return early;
  const blob = await store(dd, input.body, { expectHash: input.expectHash });
  if ("ok" in blob) return blob;
  return withPageLock(dd.db, input.pageId, async (tx): Promise<FileUploaded | UploadRefusal> => {
    const locked = await pageAccess(tx, input, { lock: true });
    const refused = refuseWrite(locked, input.actor, channel, "file");
    if (refused) return refused;
    const current = (await latestVersion(tx, input.pageId))?.number ?? null;
    if (input.baseVersion !== undefined && input.baseVersion !== current) {
      return { ok: false, reason: "stale-base", currentVersion: current, message: `The page has moved on to version ${current}: read it, then upload against that version.` };
    }
    // An AI saving the very file the latest version holds, under the same name, makes no version (MCP's "unchanged").
    if (channel === "mcp" && current !== null) {
      const [latest] = await tx
        .select({ hash: versions.blobHash, fileName: versions.fileName, credentialFlagged: versions.credentialFlagged, purgedAt: versions.purgedAt })
        .from(versions)
        .where(and(eq(versions.pageId, input.pageId), eq(versions.number, current)))
        .orderBy(desc(versions.number))
        .limit(1);
      if (latest && latest.purgedAt === null && latest.hash === blob.hash && latest.fileName === safeFileName(input.fileName)) {
        const same = { ok: true as const, pageId: input.pageId, version: current, ...blob, unchanged: true as const, credentialFlagged: latest.credentialFlagged };
        await input.inTransaction?.(tx, same);
        return same;
      }
    }
    const over = await refuseOverQuota(tx, locked!.page.spaceId, blob);
    if (over) return over;
    await holdBlob(tx, dd.store, blob);
    const { number } = await insertVersion(tx, {
      organisationId: input.organisationId,
      pageId: input.pageId,
      file: { hash: blob.hash, name: safeFileName(input.fileName) },
      authorIds: [input.actor.id],
      channel,
      mcpSessionId: input.mcpSessionId ?? null,
      note: input.note ?? null,
      kept: input.sourceCommit ? { sourceCommit: input.sourceCommit } : undefined,
    });
    const done = { ok: true as const, pageId: input.pageId, version: number, ...blob };
    await input.inTransaction?.(tx, done);
    return done;
  });
}

/** Where a doc's image is served: through the doc page, so only its readers reach it (`app/api/pages/[id]/images/[hash]`). */
export const imageUrl = (pageId: string, hash: string) => `/api/pages/${pageId}/images/${hash}`;

/** The hashes of the images a doc's markdown shows (`imageUrl` links, whichever page they name). */
export const imagesShownIn = (markdown: string) => new Set([...markdown.matchAll(/\/images\/([0-9a-f]{64})/g)].map((m) => m[1]!));

/**
 * An image dropped or pasted into a doc (§5.4): stored once, referenced by the doc page itself (it is
 * in no version until the session is cut), and served through the page. The editor's `onUploadImage`
 * puts the returned URL in the doc's markdown.
 */
export async function uploadDocImage(
  input: { actor: Actor; organisationId: string; pageId: string; body: AsyncIterable<Uint8Array> },
  d: Deps = {},
): Promise<({ ok: true; url: string } & StoredBlob) | UploadRefusal> {
  const dd = deps(d);
  const access = await pageAccess(dd.db, input);
  const early = refuseWrite(access, input.actor, "editor", "doc") ?? (await refuseIfFull(dd.db, access!.page.spaceId));
  if (early) return early;
  const blob = await store(dd, input.body, { accept: (type) => (IMAGE_TYPES.has(type) ? null : "Only PNG, JPEG, GIF, WebP and AVIF images go into a doc; upload anything else as a file page.") });
  if ("ok" in blob) return blob;
  return dd.db.transaction(async (tx: Tx) => {
    // Shares the space row with the write path (pageAccess `FOR SHARE`), so a right taken away waits.
    const locked = await pageAccess(tx, input, { lock: true });
    const refused = refuseWrite(locked, input.actor, "editor", "doc");
    if (refused) return refused;
    const over = await refuseOverQuota(tx, locked!.page.spaceId, blob);
    if (over) return over;
    await holdBlob(tx, dd.store, blob);
    await referenceFromPage(tx, { organisationId: input.organisationId, pageId: input.pageId, hash: blob.hash });
    return { ok: true as const, url: imageUrl(input.pageId, blob.hash), ...blob };
  });
}
