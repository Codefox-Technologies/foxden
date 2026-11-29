/**
 * Saving an artifact (design §10, §6.5): its HTML and the files it uses become the
 * page's next version, from the editor, an upload or MCP's `save_page`. Like every write it:
 *
 * - is decided from the space rights before a byte is stored, and again under the page lock; a page the
 *   actor cannot read is answered as a missing one, and an MCP save lands only where §8.3 lets it;
 * - names its base version, and is refused with the current one when that is not it (artifacts are not
 *   edited live, so there is nothing to merge into);
 * - stores its bytes first and refers to them only in the transaction that makes the version (§15.3
 *   rule 1), each held to the space's quota;
 * - is scanned for credentials (its HTML and its text assets) and flagged, never refused (§16.4);
 * - with an idempotency key (MCP), answers a retry from its receipt and never applies twice.
 *
 * What it keeps is the folder: the HTML and every file beside it, whatever its type (`keptPaths` in
 * parse.ts). A zip is the whole folder, so a file it leaves out is gone from that version, unless the
 * page still names it. A save of anything else (HTML alone, or with some files) adds to the folder of the
 * version it replaces, so editing the source keeps the images. Kept is not shown: a page is written only
 * what it names and can use (inline.ts), and only its pictures, video, audio and captions have an address
 * (media.ts); a file of another kind is never sent to a frame. The answer lists what the version holds (`kept`)
 * and which scripts, stylesheets and fonts nothing names, which so never load (`unnamed`). References to
 * another origin, or to a file the artifact does not have, are kept in the source and dropped when
 * served; the answer lists them (`dropped`), so the author is told now rather than finding a hole later.
 */
import { createHash } from "node:crypto";
import { spaceRightIncludes } from "@codefox/shared/access";
import { findCredentials, type CredentialHit } from "@codefox/shared/files/credentials.ts";
import { and, eq } from "drizzle-orm";
import { artifactSettings } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { artifactAssets, artifactMeta, versionCuts, versions, writeReceipts, type ArtifactSection, type Cut, type DroppedReference } from "@/lib/db/schema";
import { holdBlob, referenceFromVersion, storeBlob, type StoredBlob } from "@/lib/files/blobs";
import { refuseIfFull, refuseOverQuota, type OverQuota } from "@/lib/files/quota";
import { EXTRACT_MAX_BYTES } from "@/lib/files/extract";
import { blobStore, StoreRefusal, type BlobStore } from "@/lib/files/store";
import { mirroredRefusal } from "@/lib/mirror/source";
import { getPage } from "@/lib/pages/queries";
import { insertPage, newPagePlace } from "@/lib/pages/write";
import { MirroredError, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { aiReadOnly, aiWriteRefused, pageAccess, spaceForAiWrite, type Actor, type PageAccess } from "@/lib/write/access";
import { insertVersion, latestVersion } from "@/lib/write/versions";
import { analyseArtifact, byPathAlone, cleanAssetPath, keptPaths, keptType, scansAsText, scanText, unnamedPaths } from "./parse";
import { artifactVersion, readBytes, readText } from "./read";
import type { ArtifactFile } from "./zip";

export type ArtifactTarget = { pageId: string; baseVersion: number | null } | { spaceId: string; parentId: string | null; title: string; pageKey?: string | null };

export interface CutInput {
  cut?: Cut | null;
  audience?: string | null;
  otherCutPageId?: string | null;
}

export interface SaveArtifactInput {
  actor: Actor;
  /** The same person, as the reading side's queries take them. */
  viewer: Viewer;
  target: ArtifactTarget;
  html: string;
  /** Files besides the HTML, by path from its root; a path given replaces the base version's file there. */
  files?: ArtifactFile[];
  /** The files are the whole folder (a zip): what they leave out is gone, unless the page still names it. */
  whole?: boolean;
  channel: "editor" | "mcp";
  mcpSessionId?: string | null;
  note?: string | null;
  /** The git commit the artifact was built from (provenance, §10). */
  sourceCommit?: string | null;
  cut?: CutInput | null;
  /** MCP's: a retry with the same key is answered from the first call's receipt. */
  idempotencyKey?: string | null;
}

export interface ArtifactSaved {
  ok: true;
  pageId: string;
  version: number;
  credentialFlagged: boolean;
  sections: ArtifactSection[];
  readerFields: string[];
  unknownReaderFields: string[];
  dropped: DroppedReference[];
  /** How it is shown: as a sheet as tall as its content, or (an app, `<html data-frame="window">`) in a window the size of the screen. */
  frame: "sheet" | "window";
  /** Every file the version holds beside its HTML, by path. */
  kept: string[];
  /** Kept scripts, stylesheets and fonts that nothing in the artifact names, which so never load. */
  unnamed: string[];
  /**
   * Kept pictures, video and audio that its HTML and stylesheets do not name. Each answers at its path all the same
   * (folder.ts), to the page's own script and so to anyone the page is shown to: its author is told which they are.
   */
  byPath: string[];
  /** Files given and not kept. Every file given is kept now, so both are empty: they stay for callers that read them. */
  unused: string[];
  skipped: string[];
  replayed: boolean;
  /** An AI save of what the latest version holds already (MCP's "unchanged"): no version made, `version` is that one. */
  unchanged?: boolean;
}

export type ArtifactRefusal =
  | {
      ok: false;
      reason: "not-found" | "forbidden" | "mirrored" | "not-an-artifact" | "proposals-only" | "invalid-artifact" | "too-large" | "idempotency-key-reused" | "invalid-idempotency-key";
      message: string;
    }
  | { ok: false; reason: "stale-base"; currentVersion: number | null; message: string }
  | OverQuota;

const NOT_FOUND: ArtifactRefusal = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const FORBIDDEN: ArtifactRefusal = { ok: false, reason: "forbidden", message: "You can read this page but not edit it. A manager of its space can give you the edit right." };
const PROPOSALS_ONLY: ArtifactRefusal = { ok: false, reason: "proposals-only", message: "An AI writes directly only in its person's own space, or where the space's managers allow it." };
const KEY_REUSED: ArtifactRefusal = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different write. Send a new key with each new write, and the same key only to retry.",
};

class Refused extends Error {
  constructor(readonly result: ArtifactRefusal) {
    super(result.reason);
  }
}

const bytesOf = (bytes: Buffer): AsyncIterable<Uint8Array> => (async function* () {
  yield bytes;
})();
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

function refuseWrite(access: PageAccess | null, actor: Actor, channel: "editor" | "mcp"): ArtifactRefusal | null {
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  const readOnly = channel === "mcp" ? aiReadOnly(access.space, actor.id) : null;
  if (readOnly) return readOnly;
  if (!spaceRightIncludes(access.right, "edit")) return FORBIDDEN;
  if (access.page.kind !== "artifact") return { ok: false, reason: "not-an-artifact", message: "This page is a doc or a file; an artifact goes on an artifact page." };
  return channel === "mcp" ? aiWriteRefused(access.space, actor.id, PROPOSALS_ONLY) : null;
}

/** Where a new artifact page goes, checked: an editable space and a live parent, and for MCP §8.3. */
async function placeNew(db: DbOrTx, input: SaveArtifactInput & { target: { spaceId: string } }) {
  const t = input.target as { spaceId: string; parentId: string | null; title: string };
  try {
    const place = await newPagePlace(db, input.viewer, t);
    if (input.channel === "mcp") {
      const space = await spaceForAiWrite(db, t.spaceId);
      const refused = space ? aiWriteRefused(space, input.actor.id, PROPOSALS_ONLY) : PROPOSALS_ONLY;
      if (refused) return refused;
    }
    return place;
  } catch (e) {
    if (e instanceof NotFoundError) return { ...NOT_FOUND, message: "There is no space or page with that id that you can open." } as ArtifactRefusal;
    if (e instanceof MirroredError) return { ok: false as const, reason: "mirrored" as const, message: e.message };
    const space = input.channel === "mcp" ? await spaceForAiWrite(db, t.spaceId) : null;
    return (space && aiReadOnly(space, input.actor.id)) || ({ ...FORBIDDEN, message: "You can read this space but not add to it." } as ArtifactRefusal);
  }
}

const isRefusal = (x: unknown): x is ArtifactRefusal => typeof x === "object" && x !== null && (x as { ok?: unknown }).ok === false;

export async function saveArtifact(input: SaveArtifactInput, d: { db?: Db; store?: BlobStore } = {}): Promise<ArtifactSaved | ArtifactRefusal> {
  const db = d.db ?? getDb();
  const store = d.store ?? blobStore();
  const limits = artifactSettings();
  const organisationId = input.viewer.organisationId;
  const key = input.idempotencyKey ?? null;
  if (key !== null && (key.length < 1 || key.length > 200)) return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every write." };
  if (!input.html.trim()) return { ok: false, reason: "invalid-artifact", message: "An artifact needs its HTML." };
  if (input.sourceCommit && !/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(input.sourceCommit)) {
    return { ok: false, reason: "invalid-artifact", message: "source_commit is a full git commit hash: 40 (or 64) lowercase hex characters." };
  }
  if (input.cut?.audience !== undefined && input.cut.audience !== null && (input.cut.audience.trim().length < 1 || input.cut.audience.length > 200)) {
    return { ok: false, reason: "invalid-artifact", message: "audience is who the version is written for, 1 to 200 characters." };
  }

  // The files, by path (a later one wins).
  const given = new Map<string, Buffer>();
  for (const f of input.files ?? []) {
    const path = cleanAssetPath(f.path);
    if (!path) return { ok: false, reason: "invalid-artifact", message: `A file's path must be relative to the artifact's root, with no ".." in it: ${f.path.slice(0, 200)}` };
    if (path === "index.html") continue;
    given.set(path, f.bytes);
  }
  const whole = input.whole === true;
  const tooMany: ArtifactRefusal = { ok: false, reason: "too-large", message: `An artifact holds at most ${limits.maxFiles} files.` };
  const tooBig: ArtifactRefusal = { ok: false, reason: "too-large", message: `An artifact's files together hold at most ${Math.floor(limits.maxBytes / (1024 * 1024))} MB.` };
  if (given.size + 1 > limits.maxFiles) return tooMany;
  const html = Buffer.from(input.html, "utf8");
  if (html.length + [...given.values()].reduce((n, b) => n + b.length, 0) > limits.maxBytes) return tooBig;

  // A retry, answered from the receipt the first call left.
  // A new page's key joins the hash only when given, so a receipt written before keys still matches its retry.
  const targetKey =
    "pageId" in input.target
      ? ["page", input.target.pageId, input.target.baseVersion]
      : ["new", input.target.spaceId, input.target.parentId, input.target.title, ...(input.target.pageKey ? [input.target.pageKey] : [])];
  // Whether the files are the whole folder is no part of the hash: it follows from the bytes sent (a zip, or not), and
  // a receipt written before a zip was the whole folder still matches its retry.
  const requestHash = sha(JSON.stringify(["artifact", ...targetKey, sha(html), [...given].map(([p, b]) => [p, sha(b)]).sort(), input.note ?? null, input.sourceCommit ?? null, input.cut ?? null]));
  const replay = async (): Promise<ArtifactSaved | ArtifactRefusal | null> => {
    if (key === null) return null;
    const [r] = await db
      .select({ requestHash: writeReceipts.requestHash, result: writeReceipts.result })
      .from(writeReceipts)
      .where(and(eq(writeReceipts.organisationId, organisationId), eq(writeReceipts.actorId, input.actor.id), eq(writeReceipts.idempotencyKey, key)));
    if (!r) return null;
    if (r.requestHash !== requestHash) return KEY_REUSED;
    // A receipt written before a save said what it kept, or how it is shown, has neither.
    const past = r.result as unknown as Omit<ArtifactSaved, "kept" | "unnamed" | "byPath" | "frame"> & Partial<Pick<ArtifactSaved, "kept" | "unnamed" | "byPath" | "frame">>;
    return { ...past, kept: past.kept ?? [], unnamed: past.unnamed ?? [], byPath: past.byPath ?? [], frame: past.frame ?? "sheet", replayed: true };
  };
  const earlier = await replay();
  if (earlier) return earlier;

  // Decided before a byte is stored.
  let spaceId: string;
  let place: { spaceId: string; parentId: string | null; title: string } | null = null;
  if ("pageId" in input.target) {
    const access = await pageAccess(db, { organisationId, actor: input.actor, pageId: input.target.pageId });
    const refused = refuseWrite(access, input.actor, input.channel);
    if (refused) return refused;
    spaceId = access!.page.spaceId;
  } else {
    const placed = await placeNew(db, input as SaveArtifactInput & { target: { spaceId: string } });
    if (isRefusal(placed)) return placed;
    place = placed;
    spaceId = placed.spaceId;
  }
  if (input.cut?.otherCutPageId) {
    const other = await getPage(db, input.viewer, input.cut.otherCutPageId);
    if (!other || other.trashedAt) return { ok: false, reason: "not-found", message: "There is no page with the other cut's id that you can open." };
  }
  const full = await refuseIfFull(db, spaceId);
  if (full) return full;

  // What the HTML names, among the files given and the base version's, and so what the version keeps.
  const base = "pageId" in input.target && input.target.baseVersion !== null ? await artifactVersion(db, { organisationId, pageId: input.target.pageId }, input.target.baseVersion) : null;
  const carried = new Map((base?.assets ?? []).filter((a) => !given.has(a.path)).map((a) => [a.path, a]));
  const textOf = new Map<string, string>();
  for (const [path, bytes] of given) if (keptType(path).category === "style") textOf.set(path, bytes.toString("utf8"));
  for (const a of carried.values()) if (a.category === "style") textOf.set(a.path, await readText(store, a.hash));
  const analysis = analyseArtifact(input.html, new Set([...given.keys(), ...carried.keys()]), (p) => textOf.get(p) ?? null);
  const kept = keptPaths(given.keys(), carried.keys(), analysis.used, whole);
  const unnamed = unnamedPaths(kept, analysis.used);
  const byPath = byPathAlone(kept, analysis.used);
  // The limits hold the folder, what it carries forward included.
  if (kept.length + 1 > limits.maxFiles) return tooMany;
  if (html.length + kept.reduce((n, p) => n + (given.get(p)?.length ?? carried.get(p)!.size), 0) > limits.maxBytes) return tooBig;

  // The bytes first, each committed unreferenced (§15.3 rule 1).
  let entry: StoredBlob;
  const stored = new Map<string, StoredBlob>();
  try {
    entry = await storeBlob(db, store, bytesOf(html), { maxBytes: limits.maxBytes });
    for (const [path, bytes] of given) stored.set(path, await storeBlob(db, store, bytesOf(bytes), { maxBytes: limits.maxBytes }));
  } catch (e) {
    if (e instanceof StoreRefusal) return { ok: false, reason: e.reason === "too-large" ? "too-large" : "invalid-artifact", message: e.message };
    throw e;
  }

  // §16.4: the HTML and every file it keeps that a scan reads (`scansAsText`), scanned; a hit flags, never refuses.
  // One over the size a scan reads is left: the extractor holds the version for a file its page uses
  // (lib/files/extract.ts), and a file of another kind is held from an agent where the folder is handed back
  // (download.ts).
  const hits: CredentialHit[] = [...findCredentials(input.html)];
  for (const path of kept) {
    const t = keptType(path);
    const at = stored.get(path) ?? carried.get(path)!;
    if (at.size > EXTRACT_MAX_BYTES || !scansAsText(t.category, t.contentType)) continue;
    hits.push(...findCredentials(scanText(given.get(path) ?? (await readBytes(store, at.hash)))));
  }

  const keepReceipt = async (tx: Tx, pageId: string, result: ArtifactSaved) => {
    if (key === null) return;
    const kept = await tx
      .insert(writeReceipts)
      .values({ organisationId, actorId: input.actor.id, idempotencyKey: key, pageId, requestHash, result: { ...result } })
      .onConflictDoNothing()
      .returning({ key: writeReceipts.idempotencyKey });
    if (!kept.length) throw new Refused(KEY_REUSED);
  };

  const write = async (tx: Tx, pageId: string): Promise<ArtifactSaved> => {
    // The space's quota lock before the bytes' row lock, the order an upload takes them in (lib/files/quota.ts).
    const overEntry = await refuseOverQuota(tx, spaceId, entry);
    if (overEntry) throw new Refused(overEntry);
    await holdBlob(tx, store, entry);
    const { id: versionId, number, credentialFlagged } = await insertVersion(tx, {
      organisationId,
      pageId,
      artifact: { hash: entry.hash, hits },
      authorIds: [input.actor.id],
      channel: input.channel,
      mcpSessionId: input.mcpSessionId ?? null,
      note: input.note ?? null,
      kept: input.sourceCommit ? { sourceCommit: input.sourceCommit } : undefined,
    });
    for (const path of kept) {
      const fresh = stored.get(path);
      const blob = fresh ?? { hash: carried.get(path)!.hash, size: carried.get(path)!.size };
      const over = await refuseOverQuota(tx, spaceId, blob);
      if (over) throw new Refused(over);
      await holdBlob(tx, store, blob);
      await tx.insert(artifactAssets).values({ organisationId, versionId, path, blobHash: blob.hash, contentType: keptType(path).contentType, size: blob.size });
      await referenceFromVersion(tx, { organisationId, versionId, hash: blob.hash });
    }
    await tx.insert(artifactMeta).values({ organisationId, versionId, sections: analysis.sections, readerFields: analysis.readerFields, dropped: analysis.dropped });
    const cut = input.cut;
    if (cut && (cut.cut || cut.audience || cut.otherCutPageId)) {
      await tx.insert(versionCuts).values({ organisationId, versionId, cut: cut.cut ?? null, audience: cut.audience?.trim() ?? null, otherCutPageId: cut.otherCutPageId ?? null });
    }
    const result: ArtifactSaved = {
      ok: true,
      pageId,
      version: number,
      credentialFlagged,
      sections: analysis.sections,
      readerFields: analysis.readerFields,
      unknownReaderFields: analysis.unknownReaderFields,
      dropped: analysis.dropped,
      frame: analysis.window ? "window" : "sheet",
      kept,
      unnamed,
      byPath,
      unused: [],
      skipped: [],
      replayed: false,
    };
    await keepReceipt(tx, pageId, result);
    return result;
  };

  // An AI saving the HTML and the very files the version it read holds (that version is the latest, checked under the
  // lock) makes no version: MCP's "unchanged".
  const same =
    input.channel === "mcp" &&
    base !== null &&
    base.entryHash === entry.hash &&
    base.assets.length === kept.length &&
    base.assets.every((a) => (stored.get(a.path)?.hash ?? (kept.includes(a.path) ? carried.get(a.path)?.hash : undefined)) === a.hash);

  try {
    if ("pageId" in input.target) {
      const t = input.target;
      return await withPageLock(db, t.pageId, async (tx) => {
        const locked = await pageAccess(tx, { organisationId, actor: input.actor, pageId: t.pageId }, { lock: true });
        const refused = refuseWrite(locked, input.actor, input.channel);
        if (refused) throw new Refused(refused);
        const current = (await latestVersion(tx, t.pageId))?.number ?? null;
        if (current !== t.baseVersion) {
          throw new Refused({
            ok: false,
            reason: "stale-base",
            currentVersion: current,
            message: current === null ? "The page has no version yet: save it with no base version." : `The page has moved on to version ${current}. Read that version and save your change against it.`,
          });
        }
        if (same) {
          const result: ArtifactSaved = {
            ok: true,
            pageId: t.pageId,
            version: base!.number,
            credentialFlagged: base!.credentialFlagged,
            sections: base!.sections,
            readerFields: base!.readerFields,
            unknownReaderFields: analysis.unknownReaderFields,
            dropped: base!.dropped,
            frame: analysis.window ? "window" : "sheet",
            kept,
            unnamed,
            byPath,
            unused: [],
            skipped: [],
            replayed: false,
            unchanged: true,
          };
          await keepReceipt(tx, t.pageId, result);
          return result;
        }
        return write(tx, t.pageId);
      });
    }
    return await db.transaction(async (tx) => {
      const again = await placeNew(tx, input as SaveArtifactInput & { target: { spaceId: string } });
      if (isRefusal(again)) throw new Refused(again);
      const pageId = await insertPage(tx, { organisationId, ...place!, kind: "artifact", key: "pageId" in input.target ? null : (input.target.pageKey ?? null) });
      return write(tx, pageId);
    });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    if (e.result.reason === "idempotency-key-reused") return (await replay()) ?? e.result;
    return e.result;
  }
}

/** A doc's or a file's cut, said over MCP after its write (an artifact's is written with its version). */
export async function recordCut(db: DbOrTx, at: { organisationId: string; pageId: string; version: number }, cut: CutInput): Promise<void> {
  if (!cut.cut && !cut.audience && !cut.otherCutPageId) return;
  const [v] = await db
    .select({ id: versions.id })
    .from(versions)
    .where(and(eq(versions.organisationId, at.organisationId), eq(versions.pageId, at.pageId), eq(versions.number, at.version)));
  if (!v) return;
  await db
    .insert(versionCuts)
    .values({ organisationId: at.organisationId, versionId: v.id, cut: cut.cut ?? null, audience: cut.audience?.trim() || null, otherCutPageId: cut.otherCutPageId ?? null })
    .onConflictDoNothing();
}
