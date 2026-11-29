/**
 * The write path (design §6.5): the one way in for every write that does not come from the editor
 * (MCP, import, sync, restore, an accepted proposal). Each write:
 *
 * 1. is decided from the shared space rights, inside the organisation; a page the actor cannot read
 *    is answered exactly as a missing one (§7.5), a mirrored page (§5.7) is refused with where it
 *    lives, and an MCP write lands directly only where §8.3 lets it (`aiWritesDirectlyIn`): elsewhere
 *    it is refused, or, through `writeOrPropose` (the founder's ruling for `save_page`),
 *    filed as a proposal for a person to review (lib/proposals/write.ts), which is an existing doc's
 *    only (a new page, a file or an artifact stays refused);
 * 2. carries an idempotency key, so a retry replays the first answer and never applies twice (§12),
 *    and at most 2 MB of markdown (§15.4);
 * 3. names its base version, and is refused with the current one when that is not it (§6.5 point 2);
 * 4. is applied by the page state machine (§6.6): idle, a new version; live, a new version merged
 *    three ways into the live doc (`merge.ts`), clean or as clashes (`clash.ts`); in clash, refused
 *    as retryable; and an MCP write of exactly the latest version's text makes no version at all
 *    (`unchanged`);
 * 5. runs in ONE transaction under the page lock (`withPageLock`, taken first): the version, the Yjs
 *    update into the live doc, the new base, the clashes, the index seam, the credential flag, the
 *    outbox events and the receipt are all committed together or not at all.
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { yDocToMarkdown } from "@/lib/doc/codec";
import { withPageLock, type DocState } from "@/lib/doc/log";
import { docState, versions, writeReceipts, type VersionChannel } from "@/lib/db/schema";
import { mirroredRefusal } from "@/lib/mirror/source";
import { aiReadOnly, aiWritesDirectlyIn, ARCHIVED_WORDS, askedTail, pageAccess, type Actor, type Asked } from "./access";
import { openClashes, recordClashes } from "./clash";
import { maxDocBytes, readLiveDoc, writeLiveDoc } from "./doc";
import { mergeBlocks } from "./merge";
import { insertVersion, latestVersion, versionText } from "./versions";
import { proposeLocked, type Proposed, type ProposeRefused } from "@/lib/proposals/write";

/** Every channel but the editor's, whose edits reach a page through the live session. */
export type OutsideChannel = Exclude<VersionChannel, "editor">;

export interface WriteInput {
  actor: Actor;
  organisationId: string;
  pageId: string;
  /** The version the writer read and changed; null for a page with no version yet. */
  baseVersion: number | null;
  markdown: string;
  channel: OutsideChannel;
  /** 1 to 200 characters, unique per actor: a retry sends the same one. */
  idempotencyKey: string;
  /** An MCP write's session (§6.4); a write that carries one is an AI write, whatever its channel. */
  mcpSessionId?: string | null;
  note?: string | null;
  /** The git commit the text was built from (provenance, §10), when the writer says (MCP's `source_commit`). */
  sourceCommit?: string | null;
  /** People beside the actor whose words the version carries: an accepted proposal's proposer (§6.7). */
  coAuthorIds?: string[];
  /**
   * What the request asked, hashed, for a caller that derives `markdown` from the page under the write
   * (`edit_page`, lib/write/edit.ts): a retry that finds the page moved on is still the same request.
   */
  requestHash?: string;
  /** What the caller sent, where `markdown` is not it (`save_page`'s `link_mentions`, H18): what the request hash reads. */
  asked?: Asked;
}

export interface WriteApplied {
  ok: true;
  pageId: string;
  /** The version the write became. */
  version: number;
  /**
   * `version`: the page was idle. `merged`: merged cleanly into the live doc. `clash`: see `clashIds`. `unchanged`: an
   * MCP write of exactly the latest version's text, which makes no version (`version` is that one).
   */
  outcome: "version" | "merged" | "clash" | "unchanged";
  clashIds: string[];
  /** §16.4: saved and flagged; it cannot leave Library until the value is removed or released. */
  credentialFlagged: boolean;
  /** True when this answer is the receipt of an earlier call with the same idempotency key. */
  replayed: boolean;
}

export type WriteRefused =
  | { ok: false; reason: "not-found"; message: string }
  | { ok: false; reason: "forbidden"; message: string }
  | { ok: false; reason: "mirrored"; message: string }
  | { ok: false; reason: "proposals-only"; message: string }
  | { ok: false; reason: "not-a-doc"; message: string }
  | { ok: false; reason: "stale-base"; currentVersion: number | null; message: string }
  | { ok: false; reason: "clash"; retryable: true; currentVersion: number | null; openClashes: number; message: string }
  | { ok: false; reason: "invalid-idempotency-key"; message: string }
  | { ok: false; reason: "too-large"; message: string }
  | { ok: false; reason: "idempotency-key-reused"; message: string };

export type WriteResult = WriteApplied | WriteRefused;

/**
 * An AI write that became a proposal (question 3): the doc is unchanged, and `proposalId` waits for a page's
 * editor to review it at `reviewPath`. `replayed` when the idempotency key had filed it already.
 */
export interface WriteProposed extends Omit<Proposed, "ok"> {
  ok: true;
  outcome: "proposed";
}

/** One answer for a page that does not exist and a page the actor cannot read: nothing tells them apart. */
const NOT_FOUND: WriteRefused = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const KEY_REUSED: WriteRefused = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different write. Send a new key with each new write, and the same key only to retry.",
};

/** Thrown to roll the write back when another transaction took its idempotency key first. */
class KeyTaken extends Error {}

/** What every write is checked for before anything is read: its key and its size. */
function malformed(input: WriteInput): WriteRefused | null {
  if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200) {
    return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every write." };
  }
  if (Buffer.byteLength(input.markdown) > maxDocBytes()) {
    return { ok: false, reason: "too-large", message: `A doc holds at most ${env().LIBRARY_MAX_DOC_MB} MB of text. Split it into several pages, or save it as a file.` };
  }
  return null;
}

export function writePage(input: WriteInput, db: DbOrTx = getDb()): Promise<WriteResult> {
  return write(input, db, false) as Promise<WriteResult>;
}

/**
 * `writePage`, except that an AI write into a space where AI only proposes (§8.3), or a write by someone who
 * reads the page but may not edit it, is filed as a proposal on the doc's version it read (where the space
 * lets them suggest) and answered `outcome: "proposed"`, rather than refused `proposals-only` or `forbidden`
 * (question 3's ruling, for MCP's `save_page`). A page with no version yet is still refused: a proposal
 * changes an existing doc.
 */
export function writeOrPropose(input: WriteInput, db: DbOrTx = getDb()): Promise<WriteResult | WriteProposed | ProposeRefused> {
  return write(input, db, true);
}

async function write(input: WriteInput, db: DbOrTx, propose: boolean): Promise<WriteResult | WriteProposed | ProposeRefused> {
  const refused = malformed(input);
  if (refused) return refused;
  // Before the lock, so a missing page takes none (taking it would make the page's doc_state row).
  const access = await pageAccess(db, input);
  if (!access) return NOT_FOUND;
  // Edited in git (§5.7); its mirror writes through `insertVersion`, never here. A space's kind never changes.
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  try {
    return await withPageLock(db, input.pageId, (tx, state) => apply(tx, state, input, propose));
  } catch (e) {
    if (e instanceof KeyTaken) return KEY_REUSED;
    throw e;
  }
}

/**
 * The write, for a caller already holding the page lock (`withPageLock`): an accepted proposal
 * (lib/proposals/accept.ts) decides what to write from the page as the lock finds it, and records its
 * decisions in the same transaction. Everything `writePage` checks is checked again here.
 */
export async function applyWrite(tx: Tx, state: DocState, input: WriteInput): Promise<WriteResult> {
  return malformed(input) ?? ((await apply(tx, state, input, false)) as WriteResult);
}

function requestHash(input: WriteInput): string {
  if (input.requestHash) return input.requestHash;
  const fields = [
    input.pageId,
    input.baseVersion,
    input.channel,
    input.asked?.markdown ?? input.markdown,
    input.mcpSessionId ?? null,
    input.note ?? null,
    ...(input.sourceCommit ? [input.sourceCommit] : []),
    ...askedTail(input.asked?.linkMentions),
  ];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

async function apply(tx: Tx, state: DocState, input: WriteInput, propose: boolean): Promise<WriteResult | WriteProposed | ProposeRefused> {
  const { actor, organisationId, pageId } = input;
  const access = await pageAccess(tx, input, { lock: true });
  if (!access) return NOT_FOUND;
  if (access.mirror) return { ok: false, reason: "mirrored", message: mirroredRefusal(access.mirror) };
  // Question 3: what may not be written may be proposed, by whoever the space lets suggest.
  const proposal = () =>
    proposeLocked(tx, {
      actor,
      organisationId,
      pageId,
      baseVersion: input.baseVersion!,
      markdown: input.markdown,
      note: input.note ?? null,
      idempotencyKey: input.idempotencyKey,
      mcpSessionId: input.mcpSessionId ?? null,
      requestHash: input.requestHash,
      asked: input.asked,
    }).then((p) => (p.ok ? { ...p, outcome: "proposed" as const } : p));
  const ai = input.channel === "mcp" || !!input.mcpSessionId;
  // 0049: where the space's type lets AI only read, an AI write is neither a version nor a proposal.
  const readOnly = ai ? aiReadOnly(access.space, actor.id) : null;
  if (readOnly) return readOnly;
  if (access.archived) return { ok: false, reason: "forbidden", message: ARCHIVED_WORDS };
  if (access.right === "read") {
    if (propose && input.baseVersion !== null) return proposal();
    return { ok: false, reason: "forbidden", message: "You can read this page but not edit it. A manager of its space can give you the edit right." };
  }
  if (access.page.kind !== "doc") return { ok: false, reason: "not-a-doc", message: "This page holds a file or an artifact, not a doc's text." };

  const hash = requestHash(input);
  const [receipt] = await tx
    .select({ requestHash: writeReceipts.requestHash, result: writeReceipts.result })
    .from(writeReceipts)
    .where(and(eq(writeReceipts.organisationId, organisationId), eq(writeReceipts.actorId, actor.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey)));
  if (receipt) return receipt.requestHash === hash ? { ...(receipt.result as unknown as WriteApplied), replayed: true } : KEY_REUSED;

  if (ai && !aiWritesDirectlyIn(access.space, actor.id)) {
    if (propose && input.baseVersion !== null) return proposal();
    return {
      ok: false,
      reason: "proposals-only",
      message:
        "This space takes AI edits as proposals for a person to review, and this write cannot be one: a proposal changes a doc that already has a version, " +
        "against the version it read (propose_edit, or save_page with base_version). " +
        'Save it in your own personal space, or ask a manager of this space to switch on "AI edits save at once" in its settings (or a manager to let AI write in its type, under Settings, Space types).',
    };
  }

  const current = (await latestVersion(tx, pageId))?.number ?? null;
  if (state.state === "clash") {
    return {
      ok: false,
      reason: "clash",
      retryable: true,
      currentVersion: current,
      openClashes: (await openClashes(tx, pageId)).length,
      message: "The page has an unresolved clash between live edits and an earlier write. Try again once a person has resolved it.",
    };
  }
  if (current !== input.baseVersion) {
    return {
      ok: false,
      reason: "stale-base",
      currentVersion: current,
      message:
        current === null
          ? "The page has no version yet: write it with no base version."
          : `The page has moved on to version ${current}. Read that version and write your change against it.`,
    };
  }

  // An AI saving exactly what the latest version says makes no version (release 1, item 6): answered "unchanged", and kept
  // as the key's receipt so a retry answers the same. A live session has nothing to merge from it either.
  if (input.channel === "mcp" && current !== null) {
    const [latest] = await tx
      .select({ markdown: versions.markdown, credentialFlagged: versions.credentialFlagged })
      .from(versions)
      .where(and(eq(versions.pageId, pageId), eq(versions.number, current)));
    if (latest && latest.markdown === input.markdown) {
      const same: WriteApplied = { ok: true, pageId, version: current, outcome: "unchanged", clashIds: [], credentialFlagged: latest.credentialFlagged, replayed: false };
      await keepReceipt(tx, input, hash, same);
      return same;
    }
  }

  const version = await insertVersion(tx, {
    organisationId,
    pageId,
    markdown: input.markdown,
    authorIds: [actor.id, ...(input.coAuthorIds ?? [])],
    channel: input.channel,
    mcpSessionId: input.mcpSessionId,
    note: input.note,
    kept: input.sourceCommit ? { sourceCommit: input.sourceCommit } : undefined,
  });

  let clashIds: string[] = [];
  if (state.state === "live") {
    // The base moves to the write; the live doc becomes the write plus the session's unsaved edits.
    const doc = await readLiveDoc(tx, pageId);
    const base = (await versionText(tx, pageId, state.baseVersion)) ?? "";
    const merged = mergeBlocks(base, yDocToMarkdown(doc), input.markdown);
    await writeLiveDoc(tx, { organisationId, pageId, authorId: actor.id }, doc, merged.markdown);
    clashIds = await recordClashes(tx, { organisationId, pageId, baseVersion: state.baseVersion, incomingVersion: version.number }, doc, merged, { base, incoming: input.markdown });
    await tx
      .update(docState)
      .set({ baseVersion: version.number, state: clashIds.length ? "clash" : "live", updatedAt: sql`now()` })
      .where(eq(docState.pageId, pageId));
  }

  const result: WriteApplied = {
    ok: true,
    pageId,
    version: version.number,
    outcome: state.state === "idle" ? "version" : clashIds.length ? "clash" : "merged",
    clashIds,
    credentialFlagged: version.credentialFlagged,
    replayed: false,
  };
  await keepReceipt(tx, input, hash, result);
  return result;
}

async function keepReceipt(tx: Tx, input: WriteInput, hash: string, result: WriteApplied): Promise<void> {
  const stored = await tx
    .insert(writeReceipts)
    .values({ organisationId: input.organisationId, actorId: input.actor.id, idempotencyKey: input.idempotencyKey, pageId: input.pageId, requestHash: hash, result: { ...result } })
    .onConflictDoNothing()
    .returning({ key: writeReceipts.idempotencyKey });
  // Taken meanwhile by a write to another page (the same page would have waited for the lock).
  if (stored.length === 0) throw new KeyTaken();
}

/**
 * Restore (§6.4): a new version holding an old version's text, through the write path like any
 * outside write (channel `restore`), so a live session merges it and a clash is a clash.
 */
export async function restoreVersion(
  input: { actor: Actor; organisationId: string; pageId: string; version: number; baseVersion: number | null; idempotencyKey: string; mcpSessionId?: string | null },
  db: Db = getDb(),
): Promise<WriteResult> {
  // Access first: what an unreadable page's versions hold is not the actor's to learn.
  if (!(await pageAccess(db, input))) return NOT_FOUND;
  const [old] = await db
    .select({ markdown: versions.markdown })
    .from(versions)
    .where(and(eq(versions.organisationId, input.organisationId), eq(versions.pageId, input.pageId), eq(versions.number, input.version)));
  if (!old) return NOT_FOUND;
  if (old.markdown === null) return { ok: false, reason: "not-a-doc", message: "That version holds a file, not a doc's text." };
  return writePage(
    {
      actor: input.actor,
      organisationId: input.organisationId,
      pageId: input.pageId,
      baseVersion: input.baseVersion,
      markdown: old.markdown,
      channel: "restore",
      idempotencyKey: input.idempotencyKey,
      mcpSessionId: input.mcpSessionId,
      note: `Restored version ${input.version}`,
    },
    db,
  );
}
