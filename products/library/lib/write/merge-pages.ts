/**
 * Merging one page into another (design §7.3, release 3; `merge_pages`): an AI folds a doc it read into another
 * doc it read, in one call, and leaves no stub. In ONE transaction, after every page it touches is locked (in
 * ascending id, lib/doc/log.ts' order) and then the space's tree lock:
 *
 * 1. Both pages' versions are the ones the caller read (`baseVersion`, `intoBaseVersion`), or it is refused
 *    `stale-base` with both current versions; a retry with the same key is answered from its receipt.
 * 2. The page it goes into gets a new version through the write path (`writePage`, channel `mcp`, with the
 *    session): its own text with the other's folded in (lib/write/fold.ts), appended or under a heading, and in it
 *    every link to the page merged away pointed at itself.
 * 3. The pages under the merged page move to the end of the other's children; then it goes to the trash (never
 *    deleted: it can be restored for `TRASH_DAYS`), keeping its key there, which a keyed save then makes anew.
 * 4. Its title and aliases become aliases of the other page, so `[[Old title]]` anywhere still resolves (0006's
 *    trigger claims every link that named it as the trash took it).
 * 5. Each page linking to it that the caller can read is rewritten to link to the other page, as a version in the
 *    session where the caller's saves land (title links only where every reader of the linking page can read the
 *    other page, as a rename's rewrite does, lib/links/rename.ts), and, where they do not, as a proposal only when it
 *    links by address (a title link already resolves through the alias). One that is neither is named.
 * 6. An audit row (`page.merged`, with the session) says what moved, so reverting the session undoes the merge as
 *    one: `undoMerge` brings the page back from the trash, puts its pages under it again and takes its names off the
 *    other page, while the revert takes the session's versions out as it does any other's.
 *
 * Both pages are docs in one space where the caller's AI writes land directly: a merge trashes a page and moves its
 * links, which no proposal can do, so where AI only proposes it is refused, saying what would let it.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { spaceRightIncludes } from "@codefox/shared/access";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { changeBy } from "@/lib/changes/by";
import { lockPages } from "@/lib/doc/log";
import { audit, links, pages, versions, writeReceipts, type RevertOutcome } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { linkable, parseDoc, redirectLinks, retargetTitleLinks, type ParsedLink } from "@/lib/links/parse";
import { key as titleKey, lockLinks, resolveTitles } from "@/lib/links/write";
import { getPage, trashCutoff, type PageView } from "@/lib/pages/queries";
import { lockSpace, movePage, restorePage, trashPage } from "@/lib/pages/write";
import { canEditPages, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import { agentsIn } from "@/lib/spaces/types";
import { aiReachIn, aiReadOnlyWords, aiWritesDirectlyIn, pageAccess, type Actor } from "./access";
import { foldText } from "./fold";
import { writeOrPropose, writePage } from "./write";

/** Who is merging: who they are to the shell's reads (`Viewer`) and to the write path (`Actor`). */
export type Merger = Viewer & Actor;

export interface MergeInput {
  person: Merger;
  /** The page folded in, which goes to the trash. */
  pageId: string;
  /** The page it is folded into, which keeps its title. */
  intoPageId: string;
  baseVersion: number;
  intoBaseVersion: number;
  /** Place the text under this heading of the other page (an existing one's section, or a new one); null appends. */
  heading: string | null;
  note: string | null;
  idempotencyKey: string;
  mcpSessionId: string;
}

export interface Merged {
  ok: true;
  /** The page it went into, and the version the merge made there (its latest, when nothing changed). */
  pageId: string;
  version: number;
  outcome: "version" | "merged" | "clash" | "unchanged";
  mergedPageId: string;
  mergedTitle: string;
  /** The names the other page answers to now that it did not before. */
  aliases: string[];
  /** The heading the text sits under, or null when it was appended. */
  heading: string | null;
  pagesMoved: number;
  /** Pages whose links now lead to it, each as a version in the session. */
  redirected: Array<{ pageId: string; title: string; version: number }>;
  /** Pages linking to it by address where the caller's saves are proposals: a person accepts each. */
  proposed: Array<{ pageId: string; title: string; proposalId: string }>;
  /** Pages whose links name it by title and were left as written: they resolve to the other page through its alias. */
  byAlias: number;
  /** Pages linking to it by address that the caller could neither change nor propose a change to. */
  notRedirected: Array<{ pageId: string; title: string }>;
  frontMatterLeftOut: string[];
  /** The merged page's key, which stays with it in the trash. */
  keyLeft: string | null;
  credentialFlagged: boolean;
  replayed: boolean;
}

export type MergeRefusal = {
  ok: false;
  reason: "not-found" | "invalid-argument" | "not-a-doc" | "mirrored" | "forbidden" | "proposals-only" | "other-space" | "inside" | "stale-base" | "credential-flagged" | "idempotency-key-reused" | "invalid-idempotency-key" | "clash" | "too-large";
  message: string;
  currentVersion?: number | null;
  intoCurrentVersion?: number | null;
  /** `admins` where the space's type lets AI only read: only an admin changes that (lib/mcp/refusals.ts). */
  who?: "admins";
};

const NOT_FOUND: MergeRefusal = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const KEY_REUSED: MergeRefusal = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different write. Send a new key with each new write, and the same key only to retry.",
};

/** The words for a merge where the caller's AI writes are proposals: what stops it, and what would let it. */
export const MERGE_PROPOSALS_ONLY =
  "This space takes AI edits as proposals for a person to review, and a merge cannot be one: it trashes a page and moves its links, which a proposal cannot do. " +
  'Propose the merged text with save_page on the page it goes into, and ask a person to merge them; or ask a manager of this space to switch on "AI edits save at once" in its settings.';

/**
 * Whether an AI's change to pages lands in this space as the screen's change would (§8.3): the caller may edit pages
 * there, and its saves land as versions. Release 3's tree changes (lib/mcp/reorganise.ts) and the merge ask it.
 */
export const aiChangesLand = (space: SpaceView, userId: string): boolean => canEditPages(space) && aiWritesDirectlyIn({ ...space, agents: agentsIn(space) }, userId);

/**
 * Where the space's type lets AI only read (0049): `forbidden` in the write path's words (`aiReadOnlyWords`), asked
 * before the caller's own right as the write path asks it; null where AI may suggest or write.
 */
export function aiOnlyReads(space: SpaceView, userId: string): { ok: false; reason: "forbidden"; message: string; who: "admins" } | null {
  if (aiReachIn({ ...space, agents: agentsIn(space) }, userId) !== "read") return null;
  return { ok: false, reason: "forbidden", message: aiReadOnlyWords({ typePlural: space.type?.plural ?? null }), who: "admins" };
}

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
/** The write path's key for one page the merge writes, from the caller's key: a retry writes each at most once. */
const innerKey = (key: string, pageId: string) => `merge:${sha(key).slice(0, 40)}:${pageId}`;

/** Thrown to roll the merge back with a refusal. */
class Refused extends Error {
  constructor(readonly refusal: MergeRefusal) {
    super(refusal.reason);
  }
}

/** Why `person` may not merge `from` into `into`, as read before anything is locked; null when they may. */
async function refusalFor(db: DbOrTx, person: Merger, from: PageView | null, into: PageView | null): Promise<MergeRefusal | null> {
  if (!from || from.trashedAt || !into || into.trashedAt) return NOT_FOUND;
  if (from.id === into.id) return { ok: false, reason: "invalid-argument", message: "A page merges into another page: page_id and into_page_id are the same." };
  for (const p of [from, into]) if (p.space.kind === "mirrored") return { ok: false, reason: "mirrored", message: mirroredRefusal(await spaceMirrorPlace(db, p.space.id)) };
  if (from.kind !== "doc" || into.kind !== "doc") return { ok: false, reason: "not-a-doc", message: "A merge folds a doc's text into a doc. A file or an artifact is moved or trashed instead (move_page)." };
  if (from.spaceId !== into.spaceId) {
    return { ok: false, reason: "other-space", message: `The two pages are in different spaces. Move "${from.title}" into "${into.space.name}" first (move_page with space), then merge.` };
  }
  const readOnly = aiOnlyReads(into.space, person.id);
  if (readOnly) return readOnly;
  if (!canEditPages(into.space)) return { ok: false, reason: "forbidden", message: "You can read these pages but not edit them. A manager of their space can give you the edit right." };
  if (!aiChangesLand(into.space, person.id)) return { ok: false, reason: "proposals-only", message: MERGE_PROPOSALS_ONLY };
  return null;
}

/** Whether `[[title]]` in `spaceId` names `pageId` alone: else a link to it is written by its address. */
async function namesAlone(tx: Tx, organisationId: string, spaceId: string, page: { id: string; title: string }): Promise<boolean> {
  if (!linkable(page.title)) return false;
  return (await resolveTitles(tx, organisationId, [{ spaceId, title: page.title }])).get(titleKey(spaceId, page.title)) === page.id;
}

/**
 * `markdown` with the links `which` picks pointed at the other page: an address link at its address, a title link
 * at its title (keeping a space prefix, and an anchor, or else the heading the text went under), or at its address
 * where its title does not name it alone. Null when nothing changed.
 */
function pointAt(markdown: string, which: (l: ParsedLink) => boolean, to: { id: string; title: string; byTitle: boolean; anchor: string | null }, from: { id: string }): string | null {
  let text = markdown;
  let changed = false;
  const byAddress = redirectLinks(text, (l) => (which(l) && l.pageId === from.id ? l.target.replace(from.id, to.id) : null));
  if (byAddress !== null) [text, changed] = [byAddress, true];
  const anchorOf = (l: ParsedLink) => l.anchor ?? to.anchor;
  const byTitle = to.byTitle
    ? redirectLinks(text, (l) => (which(l) && l.title !== null ? `${l.space ? `${l.space}:` : ""}${to.title}${anchorOf(l) ? `#${anchorOf(l)}` : ""}` : null))
    : retargetTitleLinks(text, (l) => (which(l) && l.title !== null ? `/p/${to.id}` : null));
  if (byTitle !== null) [text, changed] = [byTitle, true];
  return changed ? text : null;
}

export async function mergePages(input: MergeInput, db: Db = getDb()): Promise<Merged | MergeRefusal> {
  const { person } = input;
  const org = person.organisationId;
  const request = sha(["merge", input.pageId, input.intoPageId, input.baseVersion, input.intoBaseVersion, input.heading, input.note, input.mcpSessionId]);
  const replay = async (): Promise<Merged | MergeRefusal | null> => {
    const [receipt] = await db
      .select({ requestHash: writeReceipts.requestHash, result: writeReceipts.result })
      .from(writeReceipts)
      .where(and(eq(writeReceipts.organisationId, org), eq(writeReceipts.actorId, person.id), eq(writeReceipts.idempotencyKey, input.idempotencyKey)));
    if (!receipt) return null;
    return receipt.requestHash === request ? { ...(receipt.result as unknown as Merged), replayed: true } : KEY_REUSED;
  };
  const earlier = await replay();
  if (earlier) return earlier;

  const [from, into] = await Promise.all([getPage(db, person, input.pageId), getPage(db, person, input.intoPageId)]);
  const refused = await refusalFor(db, person, from, into);
  if (refused) return refused;
  const space = into!.space;

  try {
    return await db.transaction(async (tx) => {
      // The pages linking to it now, from the index (each version's links are its latest's), before any lock.
      const rows = await tx
        .select({ fromPageId: links.fromPageId, ordinal: links.ordinal, fromVersion: links.fromVersion })
        .from(links)
        .where(and(eq(links.organisationId, org), eq(links.toPageId, from!.id)));
      const linking = new Map<string, { version: number; ordinals: Set<number> }>();
      for (const r of rows) {
        if (r.fromPageId === from!.id || r.fromPageId === into!.id) continue;
        const entry = linking.get(r.fromPageId) ?? { version: r.fromVersion, ordinals: new Set<number>() };
        entry.ordinals.add(r.ordinal);
        linking.set(r.fromPageId, entry);
      }
      await lockPages(tx, [from!.id, into!.id, ...linking.keys()]);
      await lockSpace(tx, space.id);
      // The changes feed names the merger over MCP, in its session, for the trash and the moves below (its versions say so themselves).
      await changeBy(tx, { id: person.id, via: "mcp", session: input.mcpSessionId });

      // Again under the locks: both live, in the space, and the versions the caller read.
      const now = await tx
        .select({ id: pages.id, spaceId: pages.spaceId, title: pages.title, aliases: pages.aliases, key: pages.key, trashedAt: pages.trashedAt })
        .from(pages)
        .where(inArray(pages.id, [from!.id, into!.id]));
      const fromRow = now.find((p) => p.id === from!.id);
      const intoRow = now.find((p) => p.id === into!.id);
      if (!fromRow || !intoRow || fromRow.trashedAt || intoRow.trashedAt || fromRow.spaceId !== space.id || intoRow.spaceId !== space.id) throw new Refused(NOT_FOUND);
      const latest = async (id: string) =>
        (await tx.select({ number: versions.number, markdown: versions.markdown, flagged: versions.credentialFlagged }).from(versions).where(eq(versions.pageId, id)).orderBy(sql`${versions.number} DESC`).limit(1))[0] ?? null;
      const [fromLatest, intoLatest] = [await latest(from!.id), await latest(into!.id)];
      if (fromLatest?.number !== input.baseVersion || intoLatest?.number !== input.intoBaseVersion) {
        throw new Refused({
          ok: false,
          reason: "stale-base",
          currentVersion: fromLatest?.number ?? null,
          intoCurrentVersion: intoLatest?.number ?? null,
          message: "One of the pages has moved on from the version you read. Read both again (current_version, into_current_version) and merge against those.",
        });
      }
      if (person.kind === "agent" && (fromLatest.flagged || intoLatest.flagged)) {
        throw new Refused({ ok: false, reason: "credential-flagged", message: "One of these pages' latest versions holds a credential-shaped value, so an agent identity cannot read it or merge it. A person can." });
      }
      // The page it goes into must not be one of the pages under it, which would move inside itself.
      const above = (await tx.execute(sql`
        WITH RECURSIVE up AS (
          SELECT id, parent_id FROM pages WHERE id = ${into!.id}
          UNION ALL
          SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id
        ) SELECT 1 FROM up WHERE id = ${from!.id} LIMIT 1`)) as unknown as unknown[];
      if (above.length) throw new Refused({ ok: false, reason: "inside", message: `"${into!.title}" is inside "${from!.title}". Move it out first (move_page with parent_id), then merge.` });

      // 2. The text, with every link to the merged page pointed at the page it went into.
      const folded = foldText({ into: intoLatest.markdown ?? "", from: fromLatest.markdown ?? "", fromTitle: fromRow.title, heading: input.heading });
      const names = new Set([fromRow.title, ...fromRow.aliases].map((n) => n.toLowerCase()));
      const to = { id: into!.id, title: intoRow.title, byTitle: await namesAlone(tx, org, space.id, intoRow), anchor: folded.anchor };
      const toTheMerged = (l: ParsedLink) => l.pageId === from!.id || (l.title !== null && !l.record && (l.space === null || l.space === space.slug) && names.has(l.title.toLowerCase()));
      const markdown = pointAt(folded.markdown, toTheMerged, to, from!) ?? folded.markdown;
      const written = await writePage(
        {
          actor: { id: person.id, kind: person.kind },
          organisationId: org,
          pageId: into!.id,
          baseVersion: input.intoBaseVersion,
          markdown,
          channel: "mcp",
          idempotencyKey: innerKey(input.idempotencyKey, into!.id),
          mcpSessionId: input.mcpSessionId,
          note: input.note ?? `Merged in “${fromRow.title}”.`,
        },
        tx,
      );
      if (!written.ok) throw new Refused(written as MergeRefusal);

      // 3. Its pages to the end of the other's, then it to the trash.
      const under = await tx.select({ id: pages.id, sortKey: pages.sortKey }).from(pages).where(and(eq(pages.parentId, from!.id), isNull(pages.trashedAt))).orderBy(asc(pages.sortKey));
      for (const child of under) await movePage(tx, person, child.id, { parentId: into!.id });
      await trashPage(tx, person, from!.id);

      // 4. Its names answer for the other page, which claims every link that named it.
      const held = new Set([intoRow.title, ...intoRow.aliases].map((n) => n.toLowerCase()));
      const aliases = [...new Map([fromRow.title, ...fromRow.aliases].filter((n) => !held.has(n.toLowerCase())).map((n) => [n.toLowerCase(), n])).values()];
      if (aliases.length) await tx.update(pages).set({ aliases: [...intoRow.aliases, ...aliases] }).where(eq(pages.id, into!.id));

      // 5. The pages linking to it.
      const redirected: Merged["redirected"] = [];
      const proposed: Merged["proposed"] = [];
      const notRedirected: Merged["notRedirected"] = [];
      let byAlias = 0;
      for (const [pageId, { version, ordinals }] of [...linking].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const page = await getPage(tx, person, pageId);
        if (!page || page.trashedAt) continue; // §7.5: a page they cannot read is never touched or named
        const current = await latest(pageId);
        const said = parseDoc(current?.markdown ?? "").links.filter((l) => ordinals.has(l.ordinal));
        const byAddress = said.some((l) => l.pageId === from!.id);
        const skip = () => (byAddress ? notRedirected.push({ pageId, title: page.title }) : byAlias++);
        // An index behind its page, or text an agent may not read, is left to the alias.
        if (!current || current.number !== version || current.markdown === null || (person.kind === "agent" && current.flagged)) {
          skip();
          continue;
        }
        // A title link is rewritten only where every reader of the linking page can read the other page (lib/links/rename.ts).
        const titlesToo = page.spaceId === space.id || space.visibility === "org";
        const text = pointAt(current.markdown, (l) => ordinals.has(l.ordinal) && (l.pageId !== null || titlesToo), to, from!);
        if (text === null) {
          skip();
          continue;
        }
        const access = await pageAccess(tx, { organisationId: org, actor: person, pageId });
        const lands = !!access && !access.mirror && spaceRightIncludes(access.right, "edit") && aiWritesDirectlyIn(access.space, person.id);
        if (!lands && !byAddress) {
          byAlias++;
          continue;
        }
        const result = await writeOrPropose(
          {
            actor: { id: person.id, kind: person.kind },
            organisationId: org,
            pageId,
            baseVersion: current.number,
            markdown: text,
            channel: "mcp",
            idempotencyKey: innerKey(input.idempotencyKey, pageId),
            mcpSessionId: input.mcpSessionId,
            note: `Links lead to “${intoRow.title}” now: “${fromRow.title}” was merged into it.`,
          },
          tx,
        );
        if (result.ok && result.outcome === "proposed") proposed.push({ pageId, title: page.title, proposalId: result.proposalId });
        else if (result.ok) redirected.push({ pageId, title: page.title, version: result.version });
        else skip();
      }

      // 6. What moved, for the session's revert.
      await tx.insert(audit).values({
        id: newId("aud"),
        organisationId: org,
        actorId: person.id,
        action: "page.merged",
        subjectKind: "page",
        subjectId: from!.id,
        detail: {
          session: input.mcpSessionId,
          into: into!.id,
          intoBase: input.intoBaseVersion,
          intoVersion: written.version,
          aliases,
          pagesMoved: under.map((c) => ({ id: c.id, sortKey: c.sortKey })),
          redirected: redirected.length,
          ...(fromRow.key ? { key: fromRow.key } : {}),
        },
      });

      const answer: Merged = {
        ok: true,
        pageId: into!.id,
        version: written.version,
        outcome: written.outcome,
        mergedPageId: from!.id,
        mergedTitle: fromRow.title,
        aliases,
        heading: folded.anchor,
        pagesMoved: under.length,
        redirected,
        proposed,
        byAlias,
        notRedirected,
        frontMatterLeftOut: folded.frontMatterLeftOut,
        keyLeft: fromRow.key,
        credentialFlagged: written.credentialFlagged,
        replayed: false,
      };
      const stored = await tx
        .insert(writeReceipts)
        .values({ organisationId: org, actorId: person.id, idempotencyKey: input.idempotencyKey, pageId: into!.id, requestHash: request, result: { ...answer } })
        .onConflictDoNothing()
        .returning({ key: writeReceipts.idempotencyKey });
      if (!stored.length) throw new Refused(KEY_REUSED);
      return answer;
    });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    // Another call with the same key committed first (it took the pages' locks before this one): this is its retry.
    return (await replay()) ?? e.refusal;
  }
}

export interface MergeRecord {
  /** The page merged away, and the page it went into. */
  pageId: string;
  intoPageId: string;
  intoBase: number;
  aliases: string[];
  pagesMoved: Array<{ id: string; sortKey: string }>;
}

/** The merges a session made, newest first, by both pages' ids: what reverting it undoes besides its versions. */
export async function sessionMerges(db: DbOrTx, organisationId: string, sessionId: string): Promise<Map<string, MergeRecord>> {
  const rows = await db
    .select({ subjectId: audit.subjectId, detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, "page.merged"), sql`${audit.detail}->>'session' = ${sessionId}`))
    .orderBy(sql`${audit.createdAt} DESC`);
  const out = new Map<string, MergeRecord>();
  for (const r of rows) {
    const d = r.detail as { into: string; intoBase: number; aliases: string[]; pagesMoved: Array<{ id: string; sortKey: string }> };
    const record: MergeRecord = { pageId: r.subjectId, intoPageId: d.into, intoBase: d.intoBase, aliases: d.aliases ?? [], pagesMoved: d.pagesMoved ?? [] };
    if (!out.has(record.pageId)) out.set(record.pageId, record);
    if (!out.has(record.intoPageId)) out.set(record.intoPageId, record);
  }
  return out;
}

/** The merged-away pages among these records, for a revert's list of the session's pages. */
export const mergedAway = (merges: Map<string, MergeRecord>): string[] => [...new Set([...merges.values()].map((m) => m.pageId))];

/** Whether the merged page can come back for `person`: still a row, in the trash's window or live, in a space they edit. */
async function canComeBack(tx: DbOrTx, person: Merger, pageId: string): Promise<boolean> {
  const page = await getPage(tx, person, pageId);
  if (!page || !canEditPages(page.space)) return false;
  if (!page.trashedAt) return true;
  const [inWindow] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.id, pageId), gt(pages.trashedAt, trashCutoff())));
  return !!inWindow;
}

/**
 * One page of a session's merge, as its revert reaches it (lib/ai-sessions/revert.ts, under that page's lock): the
 * page merged away comes back from the trash, with the pages that were under it, and its names come off the other
 * page, whose links by those names are resolved again (`reverted`); the page it went into is left for its versions'
 * revert (null), unless the merged page cannot come back (purged, past the trash's window, or not the reverter's to
 * restore), when its text stays as it is (`conflict`), so the revert never takes away the only copy of what was
 * merged. With `apply` false it only says what it would do.
 */
export async function undoMerge(
  tx: Tx,
  person: Merger,
  merge: MergeRecord,
  pageId: string,
  apply: boolean,
): Promise<{ outcome: RevertOutcome; detail: { compare?: { from: number; to: number } } } | null> {
  if (pageId === merge.intoPageId) {
    if (await canComeBack(tx, person, merge.pageId)) return null;
    const [latest] = await tx.select({ number: versions.number }).from(versions).where(eq(versions.pageId, pageId)).orderBy(sql`${versions.number} DESC`).limit(1);
    return { outcome: "conflict", detail: { compare: { from: merge.intoBase, to: latest?.number ?? merge.intoBase } } };
  }
  const page = await getPage(tx, person, pageId);
  if (!page) return null;
  if (!canEditPages(page.space)) return { outcome: "read-only", detail: {} };
  if (!(await canComeBack(tx, person, pageId))) return { outcome: "in-trash", detail: {} };
  if (!apply) return { outcome: "reverted", detail: {} };

  if (page.trashedAt) await restorePage(tx, person, pageId);
  await lockSpace(tx, page.spaceId);
  // Its pages back under it, where nobody has moved them since.
  for (const child of merge.pagesMoved) {
    await tx.update(pages).set({ parentId: pageId, sortKey: child.sortKey }).where(and(eq(pages.id, child.id), eq(pages.parentId, merge.intoPageId), eq(pages.spaceId, page.spaceId), isNull(pages.trashedAt)));
  }
  // Its names off the other page, and every link in the space by those names resolved again: to it, now it is back
  // (a link resolved while it was in the trash may have found another page answering to its title).
  const [into] = await tx.select({ aliases: pages.aliases, spaceId: pages.spaceId }).from(pages).where(eq(pages.id, merge.intoPageId));
  const names = new Set(merge.aliases.map((a) => a.toLowerCase()));
  if (into && merge.aliases.length) {
    await tx.update(pages).set({ aliases: into.aliases.filter((a) => !names.has(a.toLowerCase())) }).where(eq(pages.id, merge.intoPageId));
    const named = await tx
      .select({ fromPageId: links.fromPageId, ordinal: links.ordinal, title: links.targetTitle, to: links.toPageId })
      .from(links)
      .where(and(eq(links.organisationId, person.organisationId), eq(links.targetSpaceId, into.spaceId), sql`lower(${links.targetTitle}) = ANY(${sql.param([...names])}::text[])`));
    if (named.length) {
      await lockLinks(tx, [into.spaceId]);
      const found = await resolveTitles(tx, person.organisationId, named.map((s) => ({ spaceId: into.spaceId, title: s.title! })));
      for (const s of named) {
        const to = found.get(titleKey(into.spaceId, s.title!)) ?? null;
        if (to !== s.to) await tx.update(links).set({ toPageId: to }).where(and(eq(links.fromPageId, s.fromPageId), eq(links.ordinal, s.ordinal)));
      }
    }
  }
  return { outcome: "reverted", detail: {} };
}
