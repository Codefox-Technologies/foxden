import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { CutInput } from "@/lib/artifacts/write";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { versions, writeReceipts, type UntrustedSource } from "@/lib/db/schema";
import { mintUpload, type Minted, type MintRefusal } from "@/lib/files/transfer";
import { safeFileName, uploadFilePage, uploadFileVersion, type FileUploaded, type UploadRefusal } from "@/lib/files/upload";
import { getPage } from "@/lib/pages/queries";
import { insertPage, newPagePlace, trashPage } from "@/lib/pages/write";
import { NotFoundError, type Viewer } from "@/lib/spaces/access";
import { aiReadOnly, aiWriteRefused, spaceForAiWrite, type Actor, type Asked } from "@/lib/write/access";
import { auditName, freeName, latestVersion } from "@/lib/write/versions";
import { copyTemplate, type CopyRefusal } from "@/lib/templates/copy";
import { writePage, type WriteInput, type WriteRefused, type WriteResult } from "@/lib/write/write";
import { markUntrusted } from "@/lib/write/untrusted";

/**
 * `save_page` making a new doc (§12): the page row and its first version, written through the write
 * path (`writePage`, channel `mcp`), commit in one transaction or not at all, so a refused write
 * (proposals only, no right, a reused key) leaves no empty page behind. Its idempotency key is the
 * write path's: a retry finds the receipt the first call left and is answered from it, as a retried
 * update is, and never makes a second page.
 */

export interface NewDocInput {
  actor: Actor;
  viewer: Viewer;
  spaceId: string;
  parentId: string | null;
  title: string;
  markdown: string;
  idempotencyKey: string;
  mcpSessionId: string;
  note?: string | null;
  sourceCommit?: string | null;
  /** The new page's key in its space (0047): a live page with it already refuses the write (`KeyTakenError`). */
  pageKey?: string | null;
  /** What the caller sent, where `markdown` is not it (`link_mentions`, H18): WriteInput's `asked`. */
  asked?: Asked;
}

const KEY_REUSED: WriteRefused = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different write. Send a new key with each new write, and the same key only to retry.",
};

const PROPOSALS_ONLY = { ok: false, reason: "proposals-only", message: "An AI writes directly only in its person's own space, or where the space's managers allow it." } as const;

/** Thrown to roll back the page row with a write the write path refused. */
class Refused extends Error {
  constructor(readonly result: WriteRefused) {
    super(result.reason);
  }
}

export async function createDocPage(input: NewDocInput, db: DbOrTx = getDb()): Promise<WriteResult> {
  const { viewer } = input;
  const write = (pageId: string): WriteInput => ({
    actor: input.actor,
    organisationId: viewer.organisationId,
    pageId,
    baseVersion: null,
    markdown: input.markdown,
    channel: "mcp",
    idempotencyKey: input.idempotencyKey,
    mcpSessionId: input.mcpSessionId,
    note: input.note ?? null,
    sourceCommit: input.sourceCommit ?? null,
    asked: input.asked,
  });

  // A retry: the page the first call made, answered from its receipt (or refused, for another request).
  const replay = async (): Promise<WriteResult | null> => {
    const [receipt] = await db
      .select({ pageId: writeReceipts.pageId })
      .from(writeReceipts)
      .where(and(eq(writeReceipts.organisationId, viewer.organisationId), eq(writeReceipts.actorId, input.actor.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey)));
    if (!receipt) return null;
    const page = await getPage(db, viewer, receipt.pageId);
    return page && page.spaceId === input.spaceId ? writePage(write(receipt.pageId), db) : KEY_REUSED;
  };

  const earlier = await replay();
  if (earlier) return earlier;
  try {
    return await db.transaction(async (tx) => {
      const pageId = await insertPage(tx, { organisationId: viewer.organisationId, spaceId: input.spaceId, parentId: input.parentId, title: input.title, kind: "doc", key: input.pageKey ?? null });
      const result = await writePage(write(pageId), tx);
      if (!result.ok) throw new Refused(result);
      return result;
    });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    // Another call with the same key committed first: this one is its retry.
    if (e.result.reason === "idempotency-key-reused") return (await replay()) ?? e.result;
    return e.result;
  }
}

/**
 * `save_page` with a file (§5.4, §12). Up to 10 MB the bytes travel in the call and become a version
 * at once: a new file page through `uploadFilePage`, or the next version of one through
 * `uploadFileVersion`, both on channel `mcp` under §8.3 with the call's session. A larger file travels
 * by a single-use upload link (`mintUpload`): for a new one, an empty file page is made for it first,
 * and its version is made when the bytes arrive, with the call's session, note, provenance and cut,
 * which the link keeps.
 *
 * The idempotency key is kept in `write_receipts`, as a doc's is, written in the upload's own
 * transaction: a retry is answered from the receipt and never applies twice, and the same key on a
 * different request is refused.
 */

export type FileTarget = { pageId: string; baseVersion: number | null } | { spaceId: string; parentId: string | null; title: string | null; pageKey?: string | null };

export interface FileSaveInput {
  actor: Actor;
  viewer: Viewer;
  target: FileTarget;
  fileName: string | null;
  idempotencyKey: string;
  mcpSessionId: string;
  note: string | null;
  sourceCommit?: string | null;
  /** Which cut of an item it is (version_cuts): an upload link keeps it for the version its bytes become. */
  cut?: CutInput | null;
  /** What a page made for an upload link is: a file (the default), or an artifact whose zip the link takes (§10). */
  kind?: "file" | "artifact";
  /** Where the bytes' text came from, when from outside (lib/write/untrusted.ts): marked on the version they become. */
  untrusted?: UntrustedSource | null;
}

export interface FileSaved {
  ok: true;
  pageId: string;
  version: number;
  size: number;
  contentType: string;
  replayed: boolean;
  /** The same file as the latest version (`uploadFileVersion`): no version was made, and `version` is that one. */
  unchanged?: boolean;
  credentialFlagged?: boolean;
}

export interface UploadLink {
  ok: true;
  pageId: string;
  upload: Minted;
  replayed: boolean;
}

export type FileRefusal = UploadRefusal | MintRefusal | WriteRefused;

const bytesOf = (bytes: Buffer): AsyncIterable<Uint8Array> => (async function* () {
  yield bytes;
})();

const hashOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

class KeyTaken extends Error {}

/** The receipt this actor left under the key, if any. */
async function receiptFor(db: DbOrTx, input: FileSaveInput) {
  const [row] = await db
    .select({ pageId: writeReceipts.pageId, requestHash: writeReceipts.requestHash, result: writeReceipts.result })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, input.viewer.organisationId), eq(writeReceipts.actorId, input.actor.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey)));
  return row ?? null;
}

/** Writes the receipt in the caller's transaction; another call that took the key first rolls this one back. */
async function storeReceipt(tx: Tx, input: FileSaveInput, pageId: string, requestHash: string, result: Record<string, unknown>): Promise<void> {
  const stored = await tx
    .insert(writeReceipts)
    .values({ organisationId: input.viewer.organisationId, actorId: input.actor.id, idempotencyKey: input.idempotencyKey, pageId, requestHash, result })
    .onConflictDoNothing()
    .returning({ key: writeReceipts.idempotencyKey });
  if (!stored.length) throw new KeyTaken();
}

// A new page's key joins the hash only when given, so a receipt written before keys still matches its retry.
const targetOf = (t: FileTarget) => ("pageId" in t ? ["page", t.pageId, t.baseVersion] : ["new", t.spaceId, t.parentId, t.title, ...(t.pageKey ? [t.pageKey] : [])]);

/** A file's bytes, sent in the call, saved as a version now. */
export async function saveFileInline(input: FileSaveInput, bytes: Buffer, db: Db = getDb()): Promise<FileSaved | FileRefusal> {
  const requestHash = hashOf(["file", ...targetOf(input.target), createHash("sha256").update(bytes).digest("hex"), safeFileName(input.fileName), input.note, ...(input.sourceCommit ? [input.sourceCommit] : [])]);
  const replay = async (): Promise<FileSaved | FileRefusal | null> => {
    const receipt = await receiptFor(db, input);
    if (!receipt) return null;
    return receipt.requestHash === requestHash ? { ...(receipt.result as unknown as FileSaved), replayed: true } : KEY_REUSED;
  };
  const earlier = await replay();
  if (earlier) return earlier;

  const inTransaction = async (tx: Tx, done: FileUploaded) => {
    await storeReceipt(tx, input, done.pageId, requestHash, {
      ok: true,
      pageId: done.pageId,
      version: done.version,
      size: done.size,
      contentType: done.contentType,
      replayed: false,
      ...(done.unchanged ? { unchanged: true, credentialFlagged: done.credentialFlagged } : {}),
    });
    // Bytes the latest version holds already make no version ("unchanged"): nothing to mark.
    if (input.untrusted && !done.unchanged) await markUntrusted(tx, { organisationId: input.viewer.organisationId, pageId: done.pageId, version: done.version }, input.untrusted);
  };
  const common = { fileName: input.fileName, body: bytesOf(bytes), channel: "mcp" as const, mcpSessionId: input.mcpSessionId, note: input.note, sourceCommit: input.sourceCommit ?? null, inTransaction };
  let result: FileUploaded | UploadRefusal;
  try {
    const t = input.target;
    result =
      "pageId" in t
        ? await uploadFileVersion({ ...common, actor: input.actor, organisationId: input.viewer.organisationId, pageId: t.pageId, baseVersion: t.baseVersion }, { db })
        : await uploadFilePage({ ...common, actor: { ...input.viewer, kind: input.actor.kind }, spaceId: t.spaceId, parentId: t.parentId, title: t.title, pageKey: t.pageKey ?? null }, { db });
  } catch (e) {
    if (e instanceof KeyTaken) return (await replay()) ?? KEY_REUSED;
    throw e;
  }
  if (!result.ok) return result;
  return {
    ok: true,
    pageId: result.pageId,
    version: result.version,
    size: result.size,
    contentType: result.contentType,
    replayed: false,
    ...(result.unchanged ? { unchanged: true, credentialFlagged: result.credentialFlagged } : {}),
  };
}

/**
 * A single-use link to upload a file too large for the call. For an existing file page, against its
 * base version (refused now when stale, and again when the bytes arrive). For a new one, an empty file
 * page is made first, under §8.3, with the receipt, so a retry answers with a fresh link to the same page.
 * Either way the link keeps the call's session, note, source commit and cut for the version.
 */
export async function fileUploadLink(input: FileSaveInput, db: Db = getDb()): Promise<UploadLink | FileRefusal> {
  const { viewer, actor, target } = input;
  const said = { mcpSessionId: input.mcpSessionId, note: input.note, sourceCommit: input.sourceCommit ?? null, cut: input.cut ?? null, untrusted: input.untrusted ?? null };
  const mint = (pageId: string, baseVersion: number | null) => mintUpload(db, { actor, organisationId: viewer.organisationId, pageId, baseVersion, fileName: safeFileName(input.fileName), said });
  if ("pageId" in target) {
    const current = (await latestVersion(db, target.pageId))?.number ?? null;
    const minted = await mint(target.pageId, target.baseVersion);
    if (!minted.ok) return minted;
    if (current !== target.baseVersion) {
      return { ok: false, reason: "stale-base", currentVersion: current, message: `The page has moved on to version ${current}: read it, then upload against that version.` };
    }
    return { ok: true, pageId: target.pageId, upload: minted, replayed: false };
  }

  // Provenance joins the hash only when given, so a receipt written before links kept it still matches its retry.
  const requestHash = hashOf([
    "file-link",
    ...targetOf(target),
    safeFileName(input.fileName),
    input.note,
    ...(input.kind === "artifact" ? ["artifact"] : []),
    ...(input.sourceCommit ? [input.sourceCommit] : []),
    ...(input.cut ? [input.cut] : []),
  ]);
  const answer = async (pageId: string, replayed: boolean): Promise<UploadLink | FileRefusal> => {
    const minted = await mint(pageId, null);
    return minted.ok ? { ok: true, pageId, upload: minted, replayed } : minted;
  };
  const replay = async () => {
    const receipt = await receiptFor(db, input);
    if (!receipt) return null;
    return receipt.requestHash === requestHash ? answer(receipt.pageId, true) : KEY_REUSED;
  };
  const earlier = await replay();
  if (earlier) return earlier;

  let place: Awaited<ReturnType<typeof newPagePlace>>;
  try {
    place = await newPagePlace(db, viewer, { spaceId: target.spaceId, parentId: target.parentId, title: target.title || (input.kind === "artifact" ? safeFileName(input.fileName)?.replace(/\.(zip|html?)$/i, "") || "Untitled artifact" : safeFileName(input.fileName) || "Untitled file") });
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false, reason: "not-found", message: "There is no space or page with that id that you can open." };
    const space = await spaceForAiWrite(db, target.spaceId);
    return (space && aiReadOnly(space, actor.id)) || { ok: false, reason: "forbidden", message: "You can read this space but not add to it." };
  }
  try {
    const pageId = await db.transaction(async (tx) => {
      // The space's row held as the write path holds it, so a manager switching AI writes off waits for this.
      const space = await spaceForAiWrite(tx, target.spaceId, { lock: true });
      const refused = space ? aiWriteRefused(space, actor.id, PROPOSALS_ONLY) : PROPOSALS_ONLY;
      if (refused) return refused;
      const id = await insertPage(tx, { organisationId: viewer.organisationId, ...place, kind: input.kind ?? "file", key: target.pageKey ?? null });
      await storeReceipt(tx, input, id, requestHash, { pageId: id });
      return id;
    });
    if (typeof pageId !== "string") return pageId;
    return answer(pageId, false);
  } catch (e) {
    if (e instanceof KeyTaken) return (await replay()) ?? KEY_REUSED;
    throw e;
  }
}

/**
 * `save_page`'s `version_name` (§6.4): the version a save just made, named in its own
 * transaction and audited as named at saving. A name another version of the page has is refused before the
 * save (`versionNamed`); one taken meanwhile takes the next free "<name> (2)", as two saves at once do
 * (`freeName`). A retry finds the version already named and leaves it as it is. Answers its name now.
 */
export async function nameSavedVersion(at: { actorId: string; organisationId: string; pageId: string; version: number }, name: string, db: Db = getDb()): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: versions.id, name: versions.name })
      .from(versions)
      .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), eq(versions.number, at.version)))
      .for("update");
    if (!row || row.name) return row?.name ?? null;
    const free = await freeName(tx, at.pageId, name);
    await tx.update(versions).set({ name: free }).where(eq(versions.id, row.id));
    await auditName(tx, { organisationId: at.organisationId, actorId: at.actorId, versionId: row.id, pageId: at.pageId, version: at.version, from: null, to: free, at: "save", how: "mcp" });
    return free;
  });
}

export type TemplateCopied = { ok: true; pageId: string; pages: number; replayed: boolean; keysLeftOff?: string[] };

/**
 * `save_page` with `from_template` (§7.2): WS6's `copyTemplate`, its versions written as
 * the call's AI session (so reverting the session trashes the copy), kept once per idempotency key in
 * `write_receipts` against the copy. The caller has decided the copy may land here (§8.3). Two calls racing
 * on one key keep the first copy, and the second's goes to the trash.
 */
export async function copyTemplateOnce(
  input: { actor: Actor; viewer: Viewer; templateId: string; spaceId: string; parentId: string | null; title: string | null; idempotencyKey: string; mcpSessionId: string },
  db: Db = getDb(),
): Promise<TemplateCopied | CopyRefusal | WriteRefused> {
  const { viewer } = input;
  const requestHash = hashOf(["from-template", input.templateId, input.spaceId, input.parentId, input.title, input.mcpSessionId]);
  const receiptOf = and(eq(writeReceipts.organisationId, viewer.organisationId), eq(writeReceipts.actorId, input.actor.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey));
  const replay = async (): Promise<TemplateCopied | WriteRefused | null> => {
    const [receipt] = await db.select({ requestHash: writeReceipts.requestHash, result: writeReceipts.result }).from(writeReceipts).where(receiptOf);
    if (!receipt) return null;
    return receipt.requestHash === requestHash ? { ...(receipt.result as unknown as TemplateCopied), replayed: true } : KEY_REUSED;
  };
  const earlier = await replay();
  if (earlier) return earlier;
  const copied = await copyTemplate(viewer, { templateId: input.templateId, spaceId: input.spaceId, parentId: input.parentId, title: input.title, mcpSessionId: input.mcpSessionId }, { db });
  if (!copied.ok) return copied;
  const result: TemplateCopied = { ok: true, pageId: copied.pageId, pages: copied.pages, replayed: false, ...(copied.keysLeftOff.length ? { keysLeftOff: copied.keysLeftOff } : {}) };
  const stored = await db
    .insert(writeReceipts)
    .values({ organisationId: viewer.organisationId, actorId: input.actor.id, idempotencyKey: input.idempotencyKey, pageId: copied.pageId, requestHash, result: { ...result } })
    .onConflictDoNothing()
    .returning({ key: writeReceipts.idempotencyKey });
  if (stored.length) return result;
  await trashPage(db, viewer, copied.pageId);
  return (await replay()) ?? KEY_REUSED;
}
