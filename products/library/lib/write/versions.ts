/**
 * Versions (design §5.3, §6.3, §6.4): every version is made here, under the page lock, with its
 * credential flag (§16.4: saved and flagged, never refused), its index seam, a doc's anchor seam (the
 * page's comment threads, §6.8) and its outbox events in the same transaction. A version is immutable once made (a trigger in 0001); only its name changes.
 * A name is unique on its page, ignoring case (0034), so a room or a share link pinning a named version
 * means one thing by it: a version made with a name another version has takes the next free " (2)"
 * (an archive's duplicates, or two saves at once), and renaming to a taken name is refused.
 * A file's version (§5.4) is made here too, with its reference to its bytes and its extraction job, and
 * so is an artifact's (§10), whose blob is its HTML entry (its assets are lib/artifacts/write.ts's).
 */
import { findCredentials, type CredentialHit } from "@codefox/shared/files/credentials.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { yDocToMarkdown } from "@/lib/doc/codec";
import { withPageLock, type DocState } from "@/lib/doc/log";
import { audit, docState, docUpdates, versions, type VersionChannel } from "@/lib/db/schema";
import { referenceFromVersion } from "@/lib/files/blobs";
import { enqueueExtraction } from "@/lib/files/jobs";
import { newId } from "@/lib/ids";
import { mirroredRefusal } from "@/lib/mirror/source";
import { pageAccess, requireOpenSpace, type Actor } from "./access";
import { readLiveDoc } from "./doc";
import { emit } from "./events";
import { blocksOf, sameBlocks } from "./merge";
import { anchorVersion, indexVersion } from "./seams";
import { indexFileVersion } from "@/lib/search/index";
import { emitSignedOff } from "@/lib/suite-events/signed-off";

export async function latestVersion(dbx: DbOrTx, pageId: string): Promise<{ number: number; markdown: string | null; authorIds: string[]; importedBy: string | null } | null> {
  const [row] = await dbx
    .select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds, importedBy: versions.importedBy })
    .from(versions)
    .where(eq(versions.pageId, pageId))
    .orderBy(desc(versions.number))
    .limit(1);
  return row ?? null;
}

/** A version's text: "" for no version (an empty page), null for a version that holds a file. */
export async function versionText(dbx: DbOrTx, pageId: string, number: number | null): Promise<string | null> {
  if (number === null) return "";
  const [row] = await dbx.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number)));
  return row ? row.markdown : null;
}

export interface NewVersion {
  organisationId: string;
  pageId: string;
  /** A doc's full text. Exactly one of this and `file`. */
  markdown?: string;
  /**
   * A file's bytes, already in the store under a row this transaction holds (`storeBlob`, then
   * `holdBlob`: §15.3 rule 1), and the name it was uploaded under.
   */
  file?: { hash: string; name: string | null };
  /**
   * An artifact's HTML entry (§10), in the store under a row this transaction holds, and what the save
   * found when it scanned its source and its text assets for credentials (lib/artifacts/write.ts). Its
   * assets are the caller's to refer to, in the same transaction.
   */
  artifact?: { hash: string; hits: CredentialHit[] };
  /** The people here whose words it carries; empty only for an import whose author is nobody here (`imported.author`). */
  authorIds: string[];
  channel: VersionChannel;
  mcpSessionId?: string | null;
  note?: string | null;
  name?: string | null;
  /**
   * An importer's version (channel `import`, 0015): who ran the import, and the git author's name
   * when nobody here has their address (shown, marked as imported, never an account).
   */
  imported?: { by: string | null; author?: string | null };
  /**
   * An import keeps what the version was (§5.5, A.3): its id, its number (above the page's latest;
   * an archive's withheld versions leave gaps), its time, and the git commit it came from. Every
   * other write leaves them out.
   */
  kept?: { id?: string; number?: number; createdAt?: Date; sourceCommit?: string | null };
}

/** The version of the page already called `name` (ignoring case), other than `except`, or null. */
export async function versionNamed(dbx: DbOrTx, pageId: string, name: string, except?: number): Promise<number | null> {
  const [row] = await dbx
    .select({ number: versions.number })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), sql`lower(${versions.name}) = lower(${name})`, except === undefined ? undefined : ne(versions.number, except)))
    .limit(1);
  return row?.number ?? null;
}

/** `name`, or the first of "name (2)", "name (3)"... no version of the page has, as 0034 renamed duplicates. */
export async function freeName(tx: Tx, pageId: string, name: string): Promise<string> {
  if ((await versionNamed(tx, pageId, name)) === null) return name;
  for (let n = 2; ; n++) if ((await versionNamed(tx, pageId, `${name} (${n})`)) === null) return `${name} (${n})`;
}

/** Makes the page's next version. The caller holds the page lock, which is what numbers it. */
export async function insertVersion(tx: Tx, v: NewVersion): Promise<{ id: string; number: number; credentialFlagged: boolean }> {
  if ([v.markdown, v.file, v.artifact].filter((x) => x !== undefined).length !== 1) throw new Error("a version holds a doc's text, a file or an artifact, exactly one");
  await requireOpenSpace(tx, { pageId: v.pageId });
  const next = ((await latestVersion(tx, v.pageId))?.number ?? 0) + 1;
  if (v.kept?.number !== undefined && v.kept.number < next) throw new Error(`version ${v.kept.number} of ${v.pageId} is not after its latest`);
  const number = v.kept?.number ?? next;
  const id = v.kept?.id ?? newId("ver");
  const authorIds = [...new Set(v.authorIds)];
  const row = {
    id,
    organisationId: v.organisationId,
    pageId: v.pageId,
    number,
    authorIds,
    channel: v.channel,
    mcpSessionId: v.mcpSessionId ?? null,
    note: v.note ?? null,
    name: v.name ? await freeName(tx, v.pageId, v.name) : null,
    ...(v.kept?.createdAt ? { createdAt: v.kept.createdAt } : {}),
    sourceCommit: v.kept?.sourceCommit ?? null,
    importedBy: v.imported?.by ?? null,
    importedAuthor: v.imported?.author ?? null,
  };
  const at = { organisationId: v.organisationId, pageId: v.pageId, versionId: id, version: number };
  const created = { ...at, channel: v.channel, authorIds, mcpSessionId: v.mcpSessionId ?? null };
  if (v.file) {
    // What a file holds is unknown until the extractor has read it, and unknown is flagged (§5.4,
    // §16.4): the extractor clears the flag when it finds nothing, and keeps it for a file it cannot read.
    await tx.insert(versions).values({ ...row, blobHash: v.file.hash, fileName: v.file.name, credentialFlagged: true });
    await referenceFromVersion(tx, { organisationId: v.organisationId, versionId: id, hash: v.file.hash });
    await enqueueExtraction(tx, at);
    // Searchable by title at once; its text joins the index when the extractor has read it.
    await indexFileVersion(tx, { organisationId: v.organisationId, versionId: id });
    await emit(tx, "library.version.created", created);
    return { id, number, credentialFlagged: true };
  }
  if (v.artifact) {
    // Scanned at save; the extractor reads its text for search and scans it again (lib/files/extract.ts).
    const flagged = v.artifact.hits.length > 0;
    await tx.insert(versions).values({ ...row, blobHash: v.artifact.hash, credentialFlagged: flagged });
    await referenceFromVersion(tx, { organisationId: v.organisationId, versionId: id, hash: v.artifact.hash });
    await enqueueExtraction(tx, at);
    await indexFileVersion(tx, { organisationId: v.organisationId, versionId: id });
    await emit(tx, "library.version.created", created);
    if (flagged) await emit(tx, "library.credential.flagged", { ...at, authorIds, hits: v.artifact.hits, in: "artifact" });
    return { id, number, credentialFlagged: flagged };
  }
  const markdown = v.markdown!;
  const hits = findCredentials(markdown);
  await tx.insert(versions).values({ ...row, markdown, credentialFlagged: hits.length > 0 });
  const indexed = { id, organisationId: v.organisationId, pageId: v.pageId, number, markdown };
  await indexVersion(tx, indexed);
  await anchorVersion(tx, indexed);
  await emit(tx, "library.version.created", created);
  // What kind of value, on which line: never the value (`CredentialHit` carries no text).
  if (hits.length > 0) await emit(tx, "library.credential.flagged", { ...at, authorIds, hits });
  return { id, number, credentialFlagged: hits.length > 0 };
}

export type CutResult = { ok: true; version: number } | { ok: false; reason: "clash" | "unchanged" };

/**
 * Cuts a version from the live doc (§6.3), in the caller's transaction under the page lock. Only a
 * live session is cut: an idle doc's text is already its latest version, and a doc in clash is
 * refused until its clashes are resolved. A version is made only when the doc's blocks differ from
 * its base's (`sameBlocks`: not for an empty paragraph or a blank line alone), and the base moves
 * to it.
 */
export async function cutVersion(tx: Tx, state: DocState, by: { authorIds: string[]; note?: string | null; name?: string | null }): Promise<CutResult> {
  if (state.state === "clash") return { ok: false, reason: "clash" };
  if (state.state === "idle") return { ok: false, reason: "unchanged" };
  const markdown = yDocToMarkdown(await readLiveDoc(tx, state.pageId));
  const base = (await versionText(tx, state.pageId, state.baseVersion)) ?? "";
  if (sameBlocks(blocksOf(markdown), blocksOf(base))) return { ok: false, reason: "unchanged" };
  const authorIds = by.authorIds.length > 0 ? by.authorIds : await logAuthors(tx, state.pageId);
  const name = by.name?.replace(/\s+/g, " ").trim() || null;
  const { id, number } = await insertVersion(tx, { organisationId: state.organisationId, pageId: state.pageId, markdown, authorIds, channel: "editor", note: by.note, name });
  if (name) {
    const [made] = await tx.select({ name: versions.name }).from(versions).where(eq(versions.id, id));
    await auditName(tx, { organisationId: state.organisationId, actorId: by.authorIds[0] ?? null, versionId: id, pageId: state.pageId, version: number, from: null, to: made?.name ?? name, at: "save", how: "screen" });
    await emitSignedOff(tx, { organisationId: state.organisationId, pageId: state.pageId, version: number, how: "named" });
  }
  await tx.update(docState).set({ baseVersion: number, updatedAt: sql`now()` }).where(eq(docState.pageId, state.pageId));
  return { ok: true, version: number };
}

/** Whoever wrote what the log still holds: the authors of last resort, when a session end names none. */
async function logAuthors(tx: Tx, pageId: string): Promise<string[]> {
  const rows = await tx.selectDistinct({ authorId: docUpdates.authorId }).from(docUpdates).where(eq(docUpdates.pageId, pageId));
  return rows.map((r) => r.authorId);
}

/** A save or session end refused in clash: the page's editors are told, once per clash. */
export async function tellEditorsUnsaved(tx: Tx, state: DocState, refused: "save" | "end"): Promise<void> {
  await emit(
    tx,
    "library.clash.unsaved",
    { organisationId: state.organisationId, pageId: state.pageId, version: state.baseVersion, refused },
    `library.clash.unsaved:${state.pageId}:${state.baseVersion}`,
  );
}

/** An explicit "save a version" (§6.3, §6.4), with a note and an optional name. Refused in clash. */
export function saveVersion(db: Db, pageId: string, by: { authorIds: string[]; note?: string | null; name?: string | null }): Promise<CutResult> {
  return withPageLock(db, pageId, async (tx, state) => {
    const cut = await cutVersion(tx, state, by);
    if (!cut.ok && cut.reason === "clash") await tellEditorsUnsaved(tx, state, "save");
    return cut;
  });
}

/**
 * The version a room or share link pins (§6.6's "Pin" row): idle, the latest version; live, a version
 * cut from the session first (if it changed anything), then that; in clash, the latest version, so
 * the unsaved session is never pinned. Null for a page with no version. The caller decides who may
 * pin; `authorIds` are the session's editors, for the cut.
 */
export function pinnableVersion(db: Db, pageId: string, by: { authorIds: string[] }): Promise<number | null> {
  return withPageLock(db, pageId, async (tx, state) => {
    if (state.state === "live") await cutVersion(tx, state, by);
    return (await latestVersion(tx, pageId))?.number ?? null;
  });
}

export type NameResult = { ok: true } | { ok: false; reason: "not-found" | "forbidden" | "mirrored" | "name-taken"; message?: string };

/**
 * Naming is audited (§6.4): a room or share link may pin by it, so who changed a label, and when, is on record.
 * `how` is where it was named, on screen or over MCP: a person's own Claude names as the person, so only `how`
 * tells the two apart (`page_history`'s `named_by`, lib/history/named-by.ts).
 */
export async function auditName(
  tx: DbOrTx,
  n: { organisationId: string; actorId: string | null; versionId: string; pageId: string; version: number; from: string | null; to: string | null; at: "save" | "history"; how: "screen" | "mcp" },
): Promise<void> {
  await tx.insert(audit).values({
    id: newId("aud"),
    organisationId: n.organisationId,
    actorId: n.actorId,
    action: "version.named",
    subjectKind: "version",
    subjectId: n.versionId,
    detail: { pageId: n.pageId, version: n.version, from: n.from, to: n.to, at: n.at, how: n.how },
  });
}

const taken = (version: number): NameResult => ({ ok: false, reason: "name-taken", message: `Version ${version} of this page already has that name. A name means one version, so choose another.` });

/** Names a version (or clears its name with null): the one thing about a version that changes. Needs `edit`; a name another version of the page has is refused. */
export async function nameVersion(
  input: { actor: Actor; organisationId: string; pageId: string; version: number; name: string | null },
  db: Db = getDb(),
): Promise<NameResult> {
  const name = input.name?.trim() || null;
  const access = await pageAccess(db, input);
  if (!access) return { ok: false, reason: "not-found" };
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  if (access.right === "read") return { ok: false, reason: "forbidden" };
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: versions.id, name: versions.name })
        .from(versions)
        .where(and(eq(versions.organisationId, input.organisationId), eq(versions.pageId, input.pageId), eq(versions.number, input.version)))
        .for("update");
      if (!row) return { ok: false, reason: "not-found" } as NameResult;
      if (row.name === name) return { ok: true } as NameResult;
      const holder = name ? await versionNamed(tx, input.pageId, name, input.version) : null;
      if (holder !== null) return taken(holder);
      await tx.update(versions).set({ name }).where(eq(versions.id, row.id));
      await auditName(tx, { organisationId: input.organisationId, actorId: input.actor.id, versionId: row.id, pageId: input.pageId, version: input.version, from: row.name, to: name, at: "history", how: "screen" });
      // A person naming a version on screen signs it off (page_history's `named_by`); clearing a name signs nothing off.
      if (name && input.actor.kind === "person") await emitSignedOff(tx, { organisationId: input.organisationId, pageId: input.pageId, version: input.version, how: "named" });
      return { ok: true } as NameResult;
    });
  } catch (e) {
    // Two people giving two versions one name at once: the unique index (0034) refuses the second.
    if (isUniqueViolation(e)) {
      return taken((await versionNamed(db, input.pageId, name!, input.version)) ?? input.version);
    }
    throw e;
  }
}
