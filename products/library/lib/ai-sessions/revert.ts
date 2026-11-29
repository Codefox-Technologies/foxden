/**
 * Reverting an AI session in one action (design §6.4, §18; phase 3's question 6).
 *
 * It works through every page the session wrote that the reverter can read, in ascending page id, each in
 * its own transaction under the page lock, with the reverter's own rights. A page they cannot read is
 * never touched or mentioned (§7.5); one they can read but not edit is listed. For each page:
 *
 * - **Nothing written since the session:** the page goes back to the version before the session's first,
 *   as a new version on channel `restore`: a doc through the write path, a file through
 *   `lib/files/restore.ts` (refused when its bytes were purged), an artifact through
 *   `lib/artifacts/restore.ts`. A page the session made goes to the trash.
 * - **Someone wrote since (or between the session's writes):** the session's changes are undone three
 *   ways, run by run, newest first: each run's last version is the base, what the page holds now is ours,
 *   and the version before the run is theirs. A clean result is written; a conflict leaves the page as it
 *   is, listed with the comparison a person needs. Nothing is ever forced. A file or an artifact cannot be
 *   merged, so one written since is listed the same way.
 * - A page in clash is listed as retryable; a live page has its session cut first, so unsaved typing is
 *   someone's later write like any other.
 *
 * Each revert is its reverter's, keyed by their idempotency key, and each page's outcome is written in the
 * transaction that changed the page, with the revert's cursor: a retry, or a "carry on" past
 * `LIBRARY_REVERT_PAGES_PER_CALL`, resumes after the last page done and applies nothing twice. A second
 * revert of the same session finds every page already as it was, and applies nothing. When the last page
 * is done, the session's open proposals are withdrawn; its comments stay.
 *
 * A page the session merged into another (`merge_pages`, lib/write/merge-pages.ts) holds no version of it, and is
 * listed all the same: it comes back from the trash with the pages that were under it, and its names come off the
 * other page, whose versions the revert takes out as any other's (`undoMerge`, under that page's lock).
 *
 * The rooms the session prepared (release 7, item 6) are reverted on every call too, each once
 * (lib/rooms/prepared-revert.ts): a held room it made is deleted, one it changed goes back as it was, and one a
 * person published or changed since is left for a person. A session that prepared rooms and wrote no page is
 * reverted for its rooms alone.
 *
 * So are the rendition marks it made (H8, `mark_rendition`; lib/pages/renditions.ts `revertSessionRenditions`): each
 * page goes back to what it was marked before the session, unless someone marked it again since.
 *
 * And so are the space types' instructions for agents it set (`add_starter_templates`; lib/templates/starters.ts
 * `revertSessionInstructions`): each type goes back to what it followed before, unless someone chose again since. A
 * session that set them and wrote no page (every starter was here already) is reverted for them alone.
 */
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { yDocToMarkdown } from "@/lib/doc/codec";
import { withPageLock, type DocState } from "@/lib/doc/log";
import { artifactAssets, docState, pages, sessionRevertPages, sessionReverts, versions, type PageKind, type RevertOutcome } from "@/lib/db/schema";
import { restoreArtifactVersion } from "@/lib/artifacts/restore";
import { copyCut, PurgedError, restoreFileVersion } from "@/lib/files/restore";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { trashPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { pageAccess, type Actor } from "@/lib/write/access";
import { readLiveDoc } from "@/lib/write/doc";
import { blocksOf, mergeBlocks, sameBlocks } from "@/lib/write/merge";
import { cutVersion } from "@/lib/write/versions";
import { writePage } from "@/lib/write/write";
import { mergedAway, sessionMerges, undoMerge, type MergeRecord } from "@/lib/write/merge-pages";
import { withdrawSessionProposals } from "./proposals";
import { readablePagesOf, sessionFacts, type SessionFacts, type SessionPageRow } from "./read";
import { newSessionRowId } from "./register";
import { parseSessionId } from "./segment";
import { preparedRoomsSeen, revertPreparedRooms, type RoomRevert } from "@/lib/rooms/prepared-revert";
import { revertSessionRenditions, sessionMarksSeen, type RenditionRevert } from "@/lib/pages/renditions";
import { revertSessionInstructions, sessionInstructionsSeen, type InstructionsRevert } from "@/lib/templates/starters";

/** A person at a screen, or over MCP: who they are to the reads and to the write path. */
export type Reverter = Viewer & Actor;

export interface RevertDetail {
  /** The version the page went back to, or would. */
  before?: number;
  /** For a page left as it is: the two versions a person compares to decide. */
  compare?: { from: number; to: number };
  /** A page the session made, left because pages someone else added are under it. */
  why?: "pages-under";
}

export interface PageOutcome {
  pageId: string;
  title: string;
  kind: PageKind;
  outcome: RevertOutcome;
  /** The version the revert made, when it made one. */
  version: number | null;
  detail: RevertDetail;
}

export interface RevertAnswer {
  ok: true;
  sessionId: string;
  /** Null for a dry run, and for a session that wrote no page (its rooms alone). */
  revertId: string | null;
  dryRun: boolean;
  /** Every page done so far (a dry run: what would happen to each), in ascending page id. */
  pages: PageOutcome[];
  /** Pages remain: call again with the same key to carry on. */
  carryOn: boolean;
  proposalsWithdrawn: number;
  /** The rooms it prepared that the reverter may see, each with what was (or would be) done to it. */
  rooms: RoomRevert[];
  /** The pages it marked as renditions (H8) that the reverter can open, each with what was (or would be) done. */
  renditions: RenditionRevert[];
  /** The space types whose instructions for agents it set, each with what was (or would be) done. */
  spaceTypes: InstructionsRevert[];
}

export type RevertRefusal = { ok: false; reason: "not-found" | "invalid-idempotency-key" | "idempotency-key-reused"; message: string };

export interface RevertDeps {
  store?: BlobStore;
  pagesPerCall?: number;
  idleMs?: number;
}

/** One version of a page as the plan reads it. */
export interface PlannedVersion {
  id: string;
  number: number;
  inSession: boolean;
  /** A doc's text. */
  markdown: string | null;
  /** A file's or an artifact's bytes, as one key (null once purged): equal keys, equal content. */
  content: string | null;
  blobHash: string | null;
  fileName: string | null;
  sourceCommit: string | null;
}

export type Plan =
  | { outcome: "reverted"; to: PlannedVersion }
  | { outcome: "merged"; markdown: string }
  | { outcome: "trashed" }
  | { outcome: "unchanged" }
  | { outcome: "conflict"; compare: { from: number; to: number } }
  | { outcome: "purged"; before: number }
  | { outcome: "no-earlier" };

const same = (a: string, b: string) => sameBlocks(blocksOf(a), blocksOf(b));

/** The runs of the session's versions next to each other in the page's history, as [start, end] indices. */
function runs(vs: PlannedVersion[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  vs.forEach((v, i) => {
    if (!v.inSession) return;
    const last = out[out.length - 1];
    if (last && last[1] === i - 1) last[1] = i;
    else out.push([i, i]);
  });
  return out;
}

/**
 * What reverting the session would do to one page, from its versions oldest first. `live` is a live doc's
 * unsaved text, when it has any the versions do not hold. Pure, so the session's page shows exactly what a
 * revert then does.
 */
export function planRevert(kind: PageKind, vs: PlannedVersion[], live?: string): Plan {
  const first = vs.findIndex((v) => v.inSession);
  if (first < 0) return { outcome: "unchanged" };
  const latest = vs[vs.length - 1]!;
  const lastOfSession = vs.findLast((v) => v.inSession)!;
  const writtenSince = vs.slice(first + 1).some((v) => !v.inSession) || (kind === "doc" && live !== undefined && !same(live, latest.markdown ?? ""));
  if (first === 0) {
    if (vs[0]!.number !== 1) return { outcome: "no-earlier" };
    return writtenSince ? { outcome: "conflict", compare: { from: lastOfSession.number, to: latest.number } } : { outcome: "trashed" };
  }
  const before = vs[first - 1]!;
  if (kind !== "doc") {
    if (before.content === null) return { outcome: "purged", before: before.number };
    if (latest.content === before.content) return { outcome: "unchanged" };
    return writtenSince ? { outcome: "conflict", compare: { from: before.number, to: latest.number } } : { outcome: "reverted", to: before };
  }
  const current = live ?? latest.markdown ?? "";
  if (same(current, before.markdown ?? "")) return { outcome: "unchanged" };
  if (!writtenSince) return { outcome: "reverted", to: before };
  let text = current;
  for (const [start, end] of runs(vs).reverse()) {
    const merged = mergeBlocks(vs[end]!.markdown ?? "", text, vs[start - 1]!.markdown ?? "");
    if (merged.clashes.length) return { outcome: "conflict", compare: { from: before.number, to: latest.number } };
    text = merged.markdown;
  }
  return same(text, current) ? { outcome: "unchanged" } : { outcome: "merged", markdown: text };
}

/** A page's versions, oldest first, as the plan reads them. */
async function plannedVersions(tx: Tx | Db, organisationId: string, pageId: string, kind: PageKind, inSession: Set<string>): Promise<PlannedVersion[]> {
  const rows = await tx
    .select({ id: versions.id, number: versions.number, markdown: versions.markdown, blobHash: versions.blobHash, fileName: versions.fileName, sourceCommit: versions.sourceCommit })
    .from(versions)
    .where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId)))
    .orderBy(asc(versions.number));
  const assets = new Map<string, string>();
  if (kind === "artifact" && rows.length) {
    const all = await tx
      .select({ versionId: artifactAssets.versionId, path: artifactAssets.path, hash: artifactAssets.blobHash })
      .from(artifactAssets)
      .where(and(eq(artifactAssets.organisationId, organisationId), inArray(artifactAssets.versionId, rows.map((r) => r.id))))
      .orderBy(asc(artifactAssets.path));
    for (const a of all) assets.set(a.versionId, `${assets.get(a.versionId) ?? ""}|${a.path}=${a.hash}`);
  }
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    inSession: inSession.has(r.id),
    markdown: r.markdown,
    content: r.blobHash ? `${r.blobHash}${assets.get(r.id) ?? ""}` : null,
    blobHash: r.blobHash,
    fileName: r.fileName,
    sourceCommit: r.sourceCommit,
  }));
}

/** "Reverted the Claude session for Ada Lovelace": every version a revert makes says whose work it undid. */
export function revertNote(facts: Pick<SessionFacts, "client" | "person">): string {
  const whose = facts.person ? ` for ${facts.person.name}` : "";
  return (facts.client ? `Reverted the ${facts.client} session${whose}` : `Reverted an AI session${whose}`).slice(0, 500);
}

const outcomeOf = (page: SessionPageRow, outcome: RevertOutcome, version: number | null = null, detail: RevertDetail = {}): PageOutcome => ({
  pageId: page.id,
  title: page.title,
  kind: page.kind,
  outcome,
  version,
  detail,
});

interface Run {
  person: Reverter;
  facts: SessionFacts;
  inSession: Set<string>;
  /** Pages the session made, by id: a page it made may go to the trash with pages under it it also made. */
  made: Set<string>;
  store: BlobStore;
  note: string;
  /** The session's merges, by both pages' ids (`sessionMerges`). */
  merges: Map<string, MergeRecord>;
}

/** Pages under this one, live, that the session did not make: they would go to the trash with it. */
async function othersUnder(tx: Tx, pageId: string, made: Set<string>): Promise<boolean> {
  const rows = (await tx.execute(sql`
    WITH RECURSIVE down AS (
      SELECT id FROM pages WHERE parent_id = ${pageId} AND trashed_at IS NULL
      UNION ALL
      SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trashed_at IS NULL
    ) SELECT id FROM down`)) as unknown as Array<{ id: string }>;
  return rows.some((r) => !made.has(r.id));
}

/** Decides one page under its lock and, unless this is a dry run, does it. Null for a page the reverter no longer reads. */
async function onePage(tx: Tx, state: DocState, run: Run, page: SessionPageRow, revertId: string | null): Promise<PageOutcome | null> {
  const { person } = run;
  const merge = run.merges.get(page.id);
  if (merge) {
    const undone = await undoMerge(tx, person, merge, page.id, revertId !== null);
    // A merged page the session also wrote goes on to have those versions taken out, now it is back.
    if (undone && !(revertId && undone.outcome === "reverted" && page.versions.length)) return outcomeOf(page, undone.outcome, null, undone.detail);
  }
  const access = await pageAccess(tx, { organisationId: person.organisationId, actor: person, pageId: page.id }, { lock: revertId !== null });
  if (!access) {
    const [row] = await tx.select({ trashedAt: pages.trashedAt }).from(pages).where(eq(pages.id, page.id));
    return row?.trashedAt ? outcomeOf(page, "in-trash") : null;
  }
  if (access.mirror || !spaceRightIncludes(access.right, "edit")) return outcomeOf(page, "read-only");
  if (state.state === "clash") return outcomeOf(page, "clash");

  let live: string | undefined;
  if (page.kind === "doc" && state.state === "live") {
    // Unsaved typing is someone's later write: a revert cuts it as a version first; a dry run reads it.
    if (revertId) await cutVersion(tx, state, { authorIds: [] });
    else live = yDocToMarkdown(await readLiveDoc(tx, page.id));
  }
  const vs = await plannedVersions(tx, person.organisationId, page.id, page.kind, run.inSession);
  const plan = planRevert(page.kind, vs, live);
  const latest = vs[vs.length - 1]?.number ?? null;
  switch (plan.outcome) {
    case "unchanged":
    case "no-earlier":
      return outcomeOf(page, plan.outcome);
    case "purged":
      return outcomeOf(page, "purged", null, { before: plan.before });
    case "conflict":
      return outcomeOf(page, "conflict", null, { compare: plan.compare });
    case "trashed": {
      if (await othersUnder(tx, page.id, run.made)) return outcomeOf(page, "conflict", null, { why: "pages-under" });
      if (revertId) await trashPage(tx, person, page.id);
      return outcomeOf(page, "trashed");
    }
    case "reverted":
    case "merged": {
      const before = plan.outcome === "reverted" ? { before: plan.to.number } : {};
      if (!revertId) return outcomeOf(page, plan.outcome, null, before);
      if (page.kind === "doc") {
        const written = await writePage(
          {
            actor: { id: person.id, kind: person.kind },
            organisationId: person.organisationId,
            pageId: page.id,
            baseVersion: latest,
            markdown: plan.outcome === "reverted" ? (plan.to.markdown ?? "") : plan.markdown,
            channel: "restore",
            idempotencyKey: `revert:${revertId}:${page.id}`,
            note: run.note,
            sourceCommit: plan.outcome === "reverted" ? plan.to.sourceCommit : null,
          },
          tx,
        );
        if (!written.ok) {
          if (written.reason === "clash") return outcomeOf(page, "clash");
          if (written.reason === "forbidden" || written.reason === "not-found" || written.reason === "mirrored") return outcomeOf(page, "read-only");
          throw new Error(`revert of ${page.id}: ${written.message}`);
        }
        if (plan.outcome === "reverted") {
          const [made] = await tx.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, page.id), eq(versions.number, written.version)));
          if (made) await copyCut(tx, person.organisationId, plan.to.id, made.id);
        }
        return outcomeOf(page, plan.outcome, written.version, before);
      }
      if (plan.outcome !== "reverted") throw new Error("a file or an artifact is never merged");
      const input = { organisationId: person.organisationId, pageId: page.id, actorId: person.id, from: plan.to, note: run.note };
      try {
        const made = page.kind === "artifact" ? await restoreArtifactVersion(tx, run.store, input) : await restoreFileVersion(tx, run.store, input);
        return outcomeOf(page, "reverted", made.number, before);
      } catch (e) {
        if (e instanceof PurgedError) return outcomeOf(page, "purged", null, before);
        throw e;
      }
    }
  }
}

/** The revert's recorded outcomes, for the pages the reverter still reads. */
async function recorded(db: Db, revertId: string, readable: SessionPageRow[]): Promise<PageOutcome[]> {
  const rows = await db.select().from(sessionRevertPages).where(eq(sessionRevertPages.revertId, revertId)).orderBy(asc(sessionRevertPages.pageId));
  const byId = new Map(readable.map((p) => [p.id, p]));
  return rows.flatMap((r) => {
    const page = byId.get(r.pageId);
    return page ? [outcomeOf(page, r.outcome, r.version, r.detail as RevertDetail)] : [];
  });
}

/** The session's pages the reverter reads, with the pages it merged away (which hold no version of it), in ascending id. */
async function sessionPages(db: Db, person: Reverter, facts: SessionFacts, merges: Map<string, MergeRecord>): Promise<SessionPageRow[]> {
  const rows = await readablePagesOf(db, person, facts.versions);
  const away = mergedAway(merges).filter((id) => !rows.some((r) => r.id === id));
  if (!away.length) return rows;
  const more = await readablePagesOf(db, person, away.map((pageId) => ({ id: "", pageId, number: 0, createdAt: facts.firstAt })));
  return [...rows, ...more.map((r) => ({ ...r, versions: [] }))].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const NOT_FOUND: RevertRefusal = { ok: false, reason: "not-found", message: "There is no AI session with that id that wrote a page you can open or prepared a room you can see." };

/**
 * Reverts the session as `person` (or, with `dryRun`, says what it would do to each page, changing
 * nothing). With the same key, a call carries on where the last stopped, and answers every page done.
 */
export async function revertSession(
  person: Reverter,
  input: { sessionId: string; idempotencyKey: string; dryRun?: boolean },
  deps: RevertDeps = {},
  db: Db = getDb(),
): Promise<RevertAnswer | RevertRefusal> {
  const key = input.idempotencyKey;
  if (!input.dryRun && (key.length < 1 || key.length > 200)) return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every revert." };
  if (!parseSessionId(input.sessionId)) return NOT_FOUND;
  const settings = togetherSettings();
  const facts = await sessionFacts(db, person.organisationId, input.sessionId, deps.idleMs ?? settings.aiSessionIdleMs);
  const merges = facts ? await sessionMerges(db, person.organisationId, input.sessionId) : new Map<string, MergeRecord>();
  const readable = facts ? await sessionPages(db, person, facts, merges) : [];
  const hasRooms = await preparedRoomsSeen(db, person, input.sessionId);
  const hasMarks = await sessionMarksSeen(db, person, input.sessionId);
  const hasTypes = await sessionInstructionsSeen(db, person, input.sessionId);
  if (!readable.length && !hasRooms && !hasMarks && !hasTypes) return NOT_FOUND;
  if (!facts) {
    // Rooms, marks and types alone: each is decided once, so the same key, or another, applies nothing twice.
    const rooms = await revertPreparedRooms(db, person, input.sessionId, { dryRun: !!input.dryRun });
    const renditions = await revertSessionRenditions(db, person, input.sessionId, { dryRun: !!input.dryRun });
    const spaceTypes = await revertSessionInstructions(db, person, input.sessionId, { dryRun: !!input.dryRun });
    return { ok: true, sessionId: input.sessionId, revertId: null, dryRun: !!input.dryRun, pages: [], carryOn: false, proposalsWithdrawn: 0, rooms, renditions, spaceTypes };
  }
  const madeBy = new Set(facts.versions.filter((v) => v.number === 1).map((v) => v.pageId));
  const run: Run = { person, facts, inSession: new Set(facts.versions.map((v) => v.id)), made: madeBy, store: deps.store ?? blobStore(), note: revertNote(facts), merges };
  const perCall = deps.pagesPerCall ?? settings.revertPagesPerCall;

  if (input.dryRun) {
    const out: PageOutcome[] = [];
    for (const page of readable.slice(0, perCall)) {
      const decided = await db.transaction(async (tx) => {
        const [s] = await tx.select({ state: docState.state, baseVersion: docState.baseVersion }).from(docState).where(eq(docState.pageId, page.id));
        // A dry run reads only the state's name: it cuts nothing and takes no lock.
        const state: DocState = { pageId: page.id, organisationId: person.organisationId, state: s?.state ?? "idle", baseVersion: s?.baseVersion ?? null, lastSeq: 0, snapshotSeq: 0, epoch: 0 };
        return onePage(tx, state, run, page, null);
      });
      if (decided) out.push(decided);
    }
    const rooms = await revertPreparedRooms(db, person, input.sessionId, { dryRun: true });
    const renditions = await revertSessionRenditions(db, person, input.sessionId, { dryRun: true });
    const spaceTypes = await revertSessionInstructions(db, person, input.sessionId, { dryRun: true });
    return { ok: true, sessionId: input.sessionId, revertId: null, dryRun: true, pages: out, carryOn: readable.length > perCall, proposalsWithdrawn: 0, rooms, renditions, spaceTypes };
  }

  await db
    .insert(sessionReverts)
    .values({ id: newSessionRowId("srv"), organisationId: person.organisationId, sessionId: input.sessionId, byId: person.id, idempotencyKey: key })
    .onConflictDoNothing();
  const [revert] = await db
    .select()
    .from(sessionReverts)
    .where(and(eq(sessionReverts.organisationId, person.organisationId), eq(sessionReverts.byId, person.id), eq(sessionReverts.idempotencyKey, key)));
  if (!revert || revert.sessionId !== input.sessionId) {
    return { ok: false, reason: "idempotency-key-reused", message: "That idempotency key was already used to revert another session. Send a new key for each revert, and the same key only to carry on." };
  }

  let withdrawn = 0;
  const rooms = await revertPreparedRooms(db, person, input.sessionId, { dryRun: false });
  const renditions = await revertSessionRenditions(db, person, input.sessionId, { dryRun: false });
  const spaceTypes = await revertSessionInstructions(db, person, input.sessionId, { dryRun: false });
  if (!revert.finishedAt) {
    const todo = readable.filter((p) => revert.afterPageId === null || p.id > revert.afterPageId);
    for (const page of todo.slice(0, perCall)) {
      await withPageLock(db, page.id, async (tx, state) => {
        const [done] = await tx.select({ pageId: sessionRevertPages.pageId }).from(sessionRevertPages).where(and(eq(sessionRevertPages.revertId, revert.id), eq(sessionRevertPages.pageId, page.id)));
        if (!done) {
          const decided = await onePage(tx, state, run, page, revert.id);
          if (decided) {
            await tx.insert(sessionRevertPages).values({ revertId: revert.id, organisationId: person.organisationId, pageId: page.id, outcome: decided.outcome, version: decided.version, detail: { ...decided.detail } });
          }
        }
        await tx.update(sessionReverts).set({ afterPageId: page.id }).where(and(eq(sessionReverts.id, revert.id), sql`(${sessionReverts.afterPageId} IS NULL OR ${sessionReverts.afterPageId} < ${page.id})`));
      });
    }
    if (todo.length <= perCall) {
      const finished = await db.update(sessionReverts).set({ finishedAt: new Date() }).where(and(eq(sessionReverts.id, revert.id), sql`${sessionReverts.finishedAt} IS NULL`)).returning({ id: sessionReverts.id });
      if (finished.length && parseSessionId(input.sessionId)?.kind === "stored") {
        withdrawn = await withdrawSessionProposals(db, { organisationId: person.organisationId, sessionId: input.sessionId, pageIds: readable.filter((p) => p.canEdit).map((p) => p.id), by: person });
      }
      return { ok: true, sessionId: input.sessionId, revertId: revert.id, dryRun: false, pages: await recorded(db, revert.id, readable), carryOn: false, proposalsWithdrawn: withdrawn, rooms, renditions, spaceTypes };
    }
    return { ok: true, sessionId: input.sessionId, revertId: revert.id, dryRun: false, pages: await recorded(db, revert.id, readable), carryOn: true, proposalsWithdrawn: 0, rooms, renditions, spaceTypes };
  }
  return { ok: true, sessionId: input.sessionId, revertId: revert.id, dryRun: false, pages: await recorded(db, revert.id, readable), carryOn: false, proposalsWithdrawn: 0, rooms, renditions, spaceTypes };
}

/** A person's latest revert of a session, as its page shows what was done. */
export async function latestRevert(person: Reverter, sessionId: string, db: Db = getDb()): Promise<{ revertId: string; finished: boolean; pages: PageOutcome[] } | null> {
  const [revert] = await db
    .select()
    .from(sessionReverts)
    .where(and(eq(sessionReverts.organisationId, person.organisationId), eq(sessionReverts.byId, person.id), eq(sessionReverts.sessionId, sessionId)))
    .orderBy(sql`${sessionReverts.createdAt} DESC`)
    .limit(1);
  if (!revert) return null;
  const facts = await sessionFacts(db, person.organisationId, sessionId, togetherSettings().aiSessionIdleMs);
  if (!facts) return null;
  const readable = await sessionPages(db, person, facts, await sessionMerges(db, person.organisationId, sessionId));
  return { revertId: revert.id, finished: revert.finishedAt !== null, pages: await recorded(db, revert.id, readable) };
}
