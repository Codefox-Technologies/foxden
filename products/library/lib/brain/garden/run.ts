/**
 * Tending one space (B3, "it tends itself"): the gardener's job, run once per space and period
 * (./schedule.ts), as the brain's agent identity, in one run of the run log (lib/brain/runs.ts).
 *
 * 1. **Lint, with no AI** (release 5's `lintSpace`, lib/pages/lint.ts), as the identity, so it reads only what an
 *    agent of the organisation may.
 * 2. **Fixes that need no AI, only where they are certain:**
 *    - a link written with a page's old name (a rename or a merge keeps it as an alias, so it resolves, release 3)
 *      pointed at the page's title now, as a rename points the links it can reach (lib/links/rename.ts), and only
 *      where every reader of the linking page can read the renamed one;
 *    - an orphan's name written plainly in another page of the space made a link to it (./mentions.ts), where the
 *      name answers to that one page alone.
 * 3. **Suggestions for a person, where lint cannot be sure** (`suggest`, H9), always for a person to accept or turn
 *    down, never made by the gardener itself, even where AI's saves land at once:
 *    - a page with few links (`FEW_LINKS`; a different `RELATED_PAGES` each run) gets a "Related" line to the page
 *      nearest it by meaning that it does not link, at least `RELATED_MIN_SIMILARITY` alike, from hybrid search's
 *      vectors (lib/search/related.ts, no model call), filed as a proposal whose note quotes the two sections that
 *      matched: in the space, or in a space the whole organisation reads, so every reader of the page can open the
 *      link; one a run per page, and none while one waits there;
 *    - a file the importer's rule pairs with a doc (lib/pages/renditions.ts `suggestRenditions`) gets a comment
 *      suggesting it be marked that doc's rendition, and of two docs with one title, the one fewer pages link to gets
 *      a comment suggesting it be merged into the other (`merge_pages`), with the reason; at most `PAIRS_PER_RUN`.
 *    Together they take at most `SUGGEST_SHARE` of the run's steps, so the catch-up (4) keeps the rest. A pair
 *    suggested once is never suggested again (the suggestion's idempotency key, kept with the proposal or the comment
 *    and read whoever filed it, `suggestedBefore`): turned down, it stays turned down.
 * 4. **Fixes AI makes, only where lint cannot decide:** a page whose backlinks changed after it did is read beside
 *    the newer pages of the space that link to it, through the payload guard (lib/brain/context.ts), asking medium
 *    effort (`CATCH_UP_EFFORT`). Where the model finds it says something they now contradict, its exact
 *    replacements are written (or suggested, where AI only suggests) only when every one fits the page (a version
 *    written so is a correction, recorded with its version, so the pages it links to are looked at next); where only
 *    some fit, those are a proposal in every space, saying how many were left out (`partialCatchUp`). What each
 *    question came to is recorded on the run (`recordQuestion`). A set of versions is settled once a question about it
 *    came to "not behind" or to edits written or suggested, whole or partly; one whose answer could not be used (edits
 *    that did not fit, the wrong shape, a write the page refused) is asked once more, by a later run, then settled
 *    (`ASKS_PER_SET`). With AI off, or `aiFixes` off, such a page is only listed in the note.
 * 5. **The note** (./note.ts): one notice per space and period to the people who manage it, counted for each of them.
 *
 * Every change goes through the write path MCP's own tools use (`writeOrPropose`, `editPage`, `proposeEdit`,
 * `addComment`), on channel `mcp` under the run's session. The certain fixes (2) and a whole catch-up (4) follow the
 * space's reach: a version where the space's type lets AI write, a proposal where it lets AI only suggest (ruling D3),
 * nothing where it lets AI only read. The suggestions (3) and a partial catch-up are proposals and comments wherever
 * AI may write or suggest: its proposals count against `openMax`, its mark and merge threads against
 * `OPEN_PAIR_THREADS`.
 * Nothing is deleted, and `revert_ai_session` with the run's id undoes the run. A fix a person turned down, or undid,
 * is never made again (its hash is in `brain_items`). Capped per run (a step is one write or one model call), at most
 * `openMax` suggestions waiting in the space, and the identity and the switches are read again before each step, so
 * a suspended agent or a switch turned off stops the run there.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { addComment } from "@/lib/comments/write";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { applyEdits, type Edit } from "@/lib/doc/edits";
import { brainRuns, pages, versions, type QuestionRecord } from "@/lib/db/schema";
import { unlinkedMentions, usableName, MAX_LIMIT as MENTION_LIMIT } from "@/lib/graph/suggestions";
import { readableSpaceIds, spacesEveryReaderReads } from "@/lib/links/queries";
import { linkable, rewriteLinks } from "@/lib/links/parse";
import { isFolder } from "@/lib/pages/folder";
import { INSTRUCTIONS_KEY } from "@/lib/pages/instructions";
import { LINT_MAX, lintSpace, type Lint } from "@/lib/pages/lint";
import { suggestRenditions } from "@/lib/pages/renditions";
import { proposeEdit } from "@/lib/proposals/write";
import { hybridOn, vectorsReady } from "@/lib/search/hybrid-settings";
import { nearestPages, templatedPageIds, type RelatedPage } from "@/lib/search/related";
import { getSpace, type SpaceView } from "@/lib/spaces/access";
import { aiReachIn, spaceForAiWrite } from "@/lib/write/access";
import { editPage } from "@/lib/write/edit";
import { writeOrPropose } from "@/lib/write/write";
import { brainModel, type BrainEffort, type BrainModel } from "../ai";
import { buildPayload } from "../context";
import { brainIdentity, type IdentityDeps } from "../identity";
import { beginRun, finishRun, madeBefore, nextStep, recordItem, recordQuestion, RunStopped, type Run } from "../runs";
import { orgSwitch, whyOff } from "../settings";
import { gardenSuggestions, openPairThreads, sendNote, type Tended } from "./note";
import { gardenOptions, suggestsByDefault, type GardenOptions } from "./options";
import { linkMentions, type MentionTarget } from "./mentions";
import { gardenSlot } from "./schedule";
import { gardenerComment } from "@/lib/waiting/garden";

export interface TendDeps extends IdentityDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: Date;
}

export type TendOutcome = { status: "tended"; runId: string; tended: Tended; stopped: string | null } | { status: "skipped"; why: string };

type Identity = Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>;

interface Ctx {
  db: Db;
  env: Env;
  run: Run;
  identity: Identity;
  space: SpaceView;
  reach: "write" | "suggest";
  options: GardenOptions;
  tended: Tended;
  /** Before each step: the identity still acts, and the gardener is still on here. */
  check(): Promise<void>;
  /** The pairs suggested before (`suggestedBefore`), read once a run. */
  suggested?: Set<string>;
  /** Suggestions (3) filed by this run, held to `SUGGEST_SHARE` of its steps. */
  offered: number;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);
const nameOf = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export async function tendSpace(db: Db, organisationId: string, spaceId: string, period: string, deps: TendDeps = {}): Promise<TendOutcome> {
  const e = deps.env ?? env();
  const off = await whyOff(db, organisationId, "garden", spaceId, e);
  if (off) return { status: "skipped", why: off };
  const identity = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
  if (!identity.ok) return { status: "skipped", why: "identity" };
  const space = await getSpace(db, identity.viewer, { id: spaceId });
  if (!space || space.kind === "mirrored") return { status: "skipped", why: "unreadable" };
  const garden = await orgSwitch(db, organisationId, "garden");
  const run = await beginRun(db, { organisationId, capability: "garden", slot: gardenSlot(spaceId, period), actorId: identity.userId, spaceId, cap: garden.cap });
  if (!run) return { status: "skipped", why: "ran" };
  // Its questions are recorded from here (0080): a run that asked none says so, where NULL means a run before it.
  await db.update(brainRuns).set({ questions: sql`coalesce(${brainRuns.questions}, '[]'::jsonb)` }).where(eq(brainRuns.id, run.id));

  const writable = await spaceForAiWrite(db, spaceId);
  const reach = writable ? aiReachIn(writable, identity.userId) : "read";
  const tended: Tended = { renamed: 0, mentions: 0, caughtUp: 0, related: 0, marks: 0, merges: 0, held: 0, behindUnchecked: 0, readOnly: reach === "read", aiOff: false };
  let stopped: RunStopped | null = null;
  try {
    const lint = (await lintSpace(db, identity.viewer, spaceId, { limit: LINT_MAX, now: deps.now }))!;
    if (reach !== "read") {
      const c: Ctx = {
        db,
        env: e,
        run,
        identity,
        space,
        reach,
        options: gardenOptions(garden.options, await suggestsByDefault(db, organisationId)),
        tended,
        offered: 0,
        check: async () => {
          const now = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
          if (!now.ok || now.userId !== identity.userId) throw new RunStopped("identity");
          const why = await whyOff(db, organisationId, "garden", spaceId, e);
          if (why) throw new RunStopped(why);
        },
      };
      await renamedLinks(c);
      await orphanMentions(c, lint);
      if (c.options.suggest) {
        await samePairs(c, lint);
        await relatedByMeaning(c);
      }
      const model = brainModel(db, run, { env: e, fetchImpl: deps.fetchImpl });
      tended.aiOff = !model.available;
      if (c.options.aiFixes && model.available) await catchUp(c, lint, model);
      else tended.behindUnchecked = lint.counts.backlinks_changed;
    }
    await finishRun(db, run, "done");
  } catch (err) {
    if (!(err instanceof RunStopped)) {
      await finishRun(db, run, "failed", "error");
      throw err;
    }
    stopped = err;
    await finishRun(db, run, "stopped", err.reason);
  }
  // The note says what holds now; a run stopped because the brain may no longer act sends none.
  if (!stopped || !["identity", "switched-off", "space-off"].includes(stopped.reason)) await sendNote(db, { run, space, period, tended });
  return { status: "tended", runId: run.id, tended, stopped: stopped?.reason ?? null };
}

async function stepsLeft(c: Ctx): Promise<number> {
  const [r] = await c.db.select({ made: brainRuns.made, calls: brainRuns.aiCalls }).from(brainRuns).where(eq(brainRuns.id, c.run.id));
  return c.run.cap - ((r?.made ?? 0) + (r?.calls ?? 0));
}

/**
 * Room for another suggestion, where AI only suggests; where it writes, a fix waits for nobody. A suggestion that is
 * a proposal wherever AI may write (`always`, the link suggestions) waits for a person in every space, so it counts.
 */
async function mayPropose(c: Ctx, always = false): Promise<boolean> {
  if ((c.reach === "write" && !always) || (await gardenSuggestions(c.db, c.run.organisationId, c.space.id)).waiting < c.options.openMax) return true;
  c.tended.held++;
  return false;
}

/** The keys not made before (a fix a person turned down or undid is never made again), as many as steps allow. */
async function fresh(c: Ctx, keys: string[]): Promise<string[]> {
  const out: string[] = [];
  const left = await stepsLeft(c);
  if (left <= 0) throw new RunStopped("cap");
  for (const k of keys) {
    if (out.length >= left) break;
    if (!(await madeBefore(c.db, c.run.organisationId, k))) out.push(k);
  }
  return out;
}

type Wrote = "version" | "proposal" | null;

/**
 * One fix through the write path, recorded once per key it carries. Keyed `garden:link:`: where it becomes a proposal
 * and a person accepts it, lint reads the version as upkeep (lib/pages/lint.ts `linkProposal`), as it reads the
 * gardener's own writes.
 */
async function writeFix(c: Ctx, pageId: string, base: number, markdown: string, keys: string[], note: string): Promise<Wrote> {
  if (!(await mayPropose(c))) return null;
  await c.check();
  await nextStep(c.db, c.run);
  const wrote = await writeOrPropose({
    actor: c.identity.actor,
    organisationId: c.run.organisationId,
    pageId,
    baseVersion: base,
    markdown,
    channel: "mcp",
    idempotencyKey: `garden:link:${c.run.id}:${hash(keys.join("\n"))}`,
    mcpSessionId: c.run.id,
    note,
  });
  return record(c, wrote, pageId, keys);
}

/**
 * Records what a fix made. `correction`: a catch-up written as a version names that version on its item, which is how
 * lint tells a correction (news to the pages it links to) from upkeep (lib/pages/lint.ts, backlinks changed).
 */
async function record(c: Ctx, wrote: Awaited<ReturnType<typeof writeOrPropose>> | Awaited<ReturnType<typeof editPage>>, pageId: string, keys: string[], correction = false): Promise<Wrote> {
  if (!wrote.ok || wrote.outcome === "unchanged") return null;
  const kind = wrote.outcome === "proposed" ? "proposal" : "version";
  const versionId =
    correction && wrote.outcome !== "proposed"
      ? ((await c.db.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, wrote.version))))[0]?.id ?? null)
      : null;
  for (const content of keys) {
    await recordItem(c.db, c.run, { kind, spaceId: c.space.id, pageId, versionId, proposalId: wrote.outcome === "proposed" ? wrote.proposalId : null, content });
  }
  return kind;
}

interface Latest {
  pageId: string;
  id: string;
  number: number;
  markdown: string | null;
  flagged: boolean;
}

async function latestOf(db: Db, pageIds: string[]): Promise<Map<string, Latest>> {
  if (!pageIds.length) return new Map();
  const rows = (await db.execute(sql`
    SELECT DISTINCT ON (v.page_id) v.page_id, v.id, v.number, v.markdown, v.credential_flagged AS flagged
      FROM versions v JOIN pages p ON p.id = v.page_id
     WHERE v.page_id = ANY(${sql.param(pageIds)}::text[]) AND p.kind = 'doc' AND p.trashed_at IS NULL
     ORDER BY v.page_id, v.number DESC`)) as unknown as Array<{ page_id: string; id: string; number: number; markdown: string | null; flagged: boolean }>;
  return new Map(rows.map((r) => [r.page_id, { pageId: r.page_id, id: r.id, number: r.number, markdown: r.markdown, flagged: r.flagged }]));
}

async function renamedLinks(c: Ctx): Promise<void> {
  const rows = (await c.db.execute(sql`
    SELECT l.from_page_id, l.ordinal, l.from_version, l.target_title, tp.id AS to_id, tp.title AS to_title
      FROM links l
      JOIN pages fp ON fp.id = l.from_page_id
      JOIN pages tp ON tp.id = l.to_page_id
      JOIN spaces ts ON ts.id = tp.space_id
     WHERE l.organisation_id = ${c.run.organisationId} AND fp.space_id = ${c.space.id}
       AND fp.trashed_at IS NULL AND tp.trashed_at IS NULL AND fp.kind = 'doc' AND fp.id <> tp.id
       AND l.target_title IS NOT NULL AND lower(l.target_title) <> lower(tp.title)
       AND lower(l.target_title) = ANY(library_lower_all(tp.aliases))
       AND (tp.space_id = fp.space_id OR ts.visibility = 'org')
       AND tp.space_id IN ${readableSpaceIds(c.identity.viewer)}
     ORDER BY l.from_page_id, l.ordinal`)) as unknown as Array<{ from_page_id: string; ordinal: number; from_version: number; target_title: string; to_id: string; to_title: string }>;
  const byPage = new Map<string, typeof rows>();
  for (const r of rows) byPage.set(r.from_page_id, [...(byPage.get(r.from_page_id) ?? []), r]);
  const latest = await latestOf(c.db, [...byPage.keys()]);
  for (const [pageId, links] of byPage) {
    const v = latest.get(pageId);
    // The index's ordinals are its latest version's; a page whose index is behind waits for the next run.
    if (!v || v.flagged || v.markdown === null || v.number !== links[0]!.from_version) continue;
    const keyOf = (l: (typeof links)[number]) => `garden:renamed:${pageId}:${nameOf(l.target_title)}:${l.to_id}`;
    const keys = await fresh(c, [...new Set(links.map(keyOf))]);
    if (!keys.length) continue;
    const titles = new Map(links.filter((l) => keys.includes(keyOf(l))).map((l) => [l.ordinal, l.to_title]));
    const markdown = rewriteLinks(v.markdown, (link) => titles.get(link.ordinal) ?? null);
    if (markdown === null) continue;
    if (await writeFix(c, pageId, v.number, markdown, keys, "The gardener pointed links written with an old name at the page's title now.")) c.tended.renamed += keys.length;
  }
}

async function orphanMentions(c: Ctx, lint: Lint): Promise<void> {
  const orphans = new Set(lint.orphans.map((o) => o.page_id));
  if (!orphans.size) return;
  // A name two pages here answer to could mean either: never linked.
  const ambiguous = new Set(lint.duplicate_names.map((d) => nameOf(d.name)));
  const found = (await unlinkedMentions(c.db, c.identity.viewer, { spaceId: c.space.id, limit: MENTION_LIMIT })).filter((s) => orphans.has(s.target.id));
  if (!found.length) return;
  const named = await c.db.select({ id: pages.id, title: pages.title, aliases: pages.aliases }).from(pages).where(inArray(pages.id, found.map((s) => s.target.id)));
  const targets = new Map<string, MentionTarget & { id: string }>();
  for (const p of named) {
    const names = [p.title, ...p.aliases].filter((n) => usableName(n) && !ambiguous.has(nameOf(n)));
    if (names.length && !ambiguous.has(nameOf(p.title))) targets.set(p.id, { id: p.id, title: p.title, names });
  }
  const byPage = new Map<string, Array<MentionTarget & { id: string }>>();
  for (const s of found) {
    const t = targets.get(s.target.id);
    if (!t) continue;
    for (const m of s.mentions) byPage.set(m.id, [...(byPage.get(m.id) ?? []), t]);
  }
  if (!byPage.size) return;
  const templates = new Set(
    (await c.db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, [...byPage.keys()]), sql`${pages.templateScope} IS NOT NULL`))).map((p) => p.id),
  );
  const latest = await latestOf(c.db, [...byPage.keys()]);
  for (const [pageId, wanted] of [...byPage].sort(([a], [b]) => a.localeCompare(b))) {
    const v = latest.get(pageId);
    if (!v || v.flagged || v.markdown === null || templates.has(pageId)) continue;
    const keyOf = (t: { id: string }) => `garden:mention:${pageId}:${t.id}`;
    const keys = await fresh(c, wanted.map(keyOf));
    if (!keys.length) continue;
    const linked = linkMentions(v.markdown, wanted.filter((t) => keys.includes(keyOf(t))));
    if (!linked) continue;
    const made = wanted.filter((t) => linked.linked.includes(t.title)).map(keyOf);
    if (await writeFix(c, pageId, v.number, linked.markdown, made, `The gardener linked ${linked.linked.map((t) => `[[${t}]]`).join(", ")}, which nothing linked to.`)) c.tended.mentions += made.length;
  }
}

/** Pairs suggested (marks and merges together) in one run, so the rest of the run keeps its steps. */
export const PAIRS_PER_RUN = 5;
/**
 * The most mark and merge threads of the gardener's open in a space at once (`openPairThreads`), apart from `openMax`:
 * they wait on a person (Inbox, Waiting for you; a merge on an agent too), so unanswered ones must never stop the space's
 * proposals and certain fixes.
 */
export const OPEN_PAIR_THREADS = 5;
/**
 * The most of a run's steps its suggestions (marks, merges and links by meaning) take: half, so the catch-up after
 * them always keeps the rest. Without it a first run's suggestions could take 15 of 20 steps and leave AI one question.
 */
export const SUGGEST_SHARE = 0.5;

/** Room in this run for another suggestion (`SUGGEST_SHARE`). */
const roomToSuggest = (c: Ctx) => c.offered < Math.floor(c.run.cap * SUGGEST_SHARE);

/** The key a pair is suggested under, for good: the suggestion's idempotency key, so a pair is suggested once ever. */
const pairKey = (what: "rendition" | "merge" | "related", a: string, b: string) => `garden:${what}:${hash(what === "rendition" ? `${a}\n${b}` : [a, b].sort().join("\n"))}`;

/**
 * Whether the gardener suggested this pair before, in any run and as any agent: its key is on one of the
 * organisation's proposals or comments, which outlive the run log (`run_log_days`, and `brain_items` with it) and a
 * change of the agent the brain acts as (an idempotency key is kept per author). Only the brain's own count: a proposal
 * a brain run filed, a comment by lib/waiting/garden.ts `gardenerComment` (deleted or not), so nobody else's key can
 * stop a pair being suggested. Read once a run.
 */
async function suggestedBefore(c: Ctx, key: string): Promise<boolean> {
  c.suggested ??= new Set(
    ((await c.db.execute(sql`
      SELECT idempotency_key AS key FROM proposals WHERE organisation_id = ${c.run.organisationId} AND idempotency_key LIKE 'garden:related:%' AND mcp_session_id LIKE 'brn\\_%'
      UNION ALL
      SELECT k.idempotency_key FROM comments k WHERE k.organisation_id = ${c.run.organisationId} AND ${gardenerComment("k")}`)) as unknown as Array<{ key: string }>).map((r) => r.key),
  );
  return c.suggested.has(key) || (await madeBefore(c.db, c.run.organisationId, key));
}

/**
 * One suggestion as a comment on the page, recorded once: `made`; `skipped` when it was made before or the page took
 * none; `held` while `OPEN_PAIR_THREADS` of them are open in the space.
 */
async function suggestByComment(c: Ctx, pageId: string, key: string, body: string): Promise<"made" | "skipped" | "held"> {
  if (await suggestedBefore(c, key)) return "skipped";
  if ((await openPairThreads(c.db, c.run.organisationId, c.space.id)) >= OPEN_PAIR_THREADS) return "held";
  await c.check();
  await nextStep(c.db, c.run);
  const said = await addComment({ actor: c.identity.actor, organisationId: c.run.organisationId, pageId, body, anchor: { kind: "page" }, idempotencyKey: key, mcpSessionId: c.run.id }, c.db);
  // Replayed: this pair was suggested before (a run whose log is gone, or another run); refused: the page took none.
  if (!said.ok || said.replayed) return "skipped";
  await recordItem(c.db, c.run, { kind: "comment", spaceId: c.space.id, pageId, content: key });
  c.suggested?.add(key);
  c.offered++;
  return "made";
}

/**
 * A file and the doc it is another format of, and two docs with one title (lint's `duplicate_names`): each suggested
 * in a comment, never marked or merged here. A file is suggested by the importer's own rule (same name once the
 * extension goes, same place). Two docs are suggested only where exactly two docs answer to the name, both by title:
 * the one fewer pages link to (else the newer) goes into the other.
 */
async function samePairs(c: Ctx, lint: Lint): Promise<void> {
  let made = 0;
  const renditions = await suggestRenditions(c.db, c.identity.viewer, c.space.id);
  for (const s of renditions?.suggestions ?? []) {
    if (made >= PAIRS_PER_RUN || !roomToSuggest(c)) return;
    const what = s.file.format ? `the ${s.file.format} copy` : "another format";
    const link = linkable(s.doc.title) ? `[[${s.doc.title}]]` : `"${s.doc.title}"`;
    const where = s.rule === "client-import" ? "the import it came from paired them" : s.place === "inside" ? "it sits inside that doc" : s.place === "format-folder" ? "it sits in a folder kept for its format beside that doc" : "they sit in the same folder";
    const body =
      `The gardener thinks this file is ${what} of ${link}: they answer to one name and ${where}. ` +
      `Marked as its rendition, search shows the document once and lint stops counting this file as a page of its own; nothing is moved or changed. ` +
      `To mark it, an agent can call mark_rendition with this page and that doc. If they are two documents, resolve this thread and it will not be suggested again.`;
    const said = await suggestByComment(c, s.file.id, pairKey("rendition", s.file.id, s.doc.id), body);
    if (said === "held") return;
    if (said === "made") {
      c.tended.marks++;
      made++;
    }
  }
  const twins = lint.duplicate_names.filter((d) => d.pages.length === 2 && d.pages.every((p) => p.kind === "doc" && p.as === "title"));
  if (!twins.length) return;
  const ids = twins.flatMap((d) => d.pages.map((p) => p.page_id));
  const facts = new Map(
    ((await c.db.execute(sql`
      SELECT p.id, p.created_at, p.kind, p.made_as_folder, p.key,
             EXISTS (SELECT 1 FROM pages k WHERE k.parent_id = p.id AND k.trashed_at IS NULL) AS holds,
             coalesce((SELECT v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 FROM versions v WHERE v.page_id = p.id ORDER BY v.number DESC LIMIT 1), true) AS empty,
             (SELECT count(DISTINCT l.from_page_id)::int FROM links l JOIN pages f ON f.id = l.from_page_id
               WHERE l.to_page_id = p.id AND l.from_page_id <> p.id AND f.trashed_at IS NULL
                 AND f.space_id IN ${spacesEveryReaderReads(c.run.organisationId, c.space.id)}) AS linked
        FROM pages p WHERE p.id = ANY(${sql.param(ids)}::text[])`)) as unknown as Array<{
      id: string;
      created_at: Date | string;
      kind: "doc";
      made_as_folder: boolean;
      key: string | null;
      holds: boolean;
      empty: boolean;
      linked: number;
    }>).map((r) => [r.id, r]),
  );
  // Two folders of one name sit in different places on purpose; an instructions page is the space's own.
  const plain = (id: string) => {
    const f = facts.get(id);
    return !!f && f.key !== INSTRUCTIONS_KEY && !isFolder({ kind: f.kind, empty: f.empty, live: false, holdsPages: f.holds, madeAsFolder: f.made_as_folder });
  };
  for (const d of twins) {
    if (made >= PAIRS_PER_RUN || !roomToSuggest(c)) return;
    if (!d.pages.every((p) => plain(p.page_id))) continue;
    const [a, b] = d.pages.map((p) => ({ ...p, ...facts.get(p.page_id)! }));
    // The page more pages link to is kept, counting only pages every reader of these two may open (this space, or one
    // the whole organisation reads): a link from elsewhere is never counted, nor named in the comment. At a tie, the older.
    const keepFirst = a!.linked !== b!.linked ? a!.linked > b!.linked : new Date(a!.created_at).getTime() <= new Date(b!.created_at).getTime();
    const [keep, away] = keepFirst ? [a!, b!] : [b!, a!];
    const body =
      `The gardener found another page in this space titled "${keep.title}" (page ${keep.page_id}), so a link to that title cannot tell the two apart. ` +
      `If they are one document, merge this page into that one: an agent can call merge_pages with this page and that page, which folds this text in, keeps every link working and can be undone. ` +
      `If they are two, rename one, and resolve this thread: it will not be suggested again.`;
    const said = await suggestByComment(c, away.page_id, pairKey("merge", away.page_id, keep.page_id), body);
    if (said === "held") return;
    if (said === "made") {
      c.tended.merges++;
      made++;
    }
  }
}

/** A page with fewer links than this, in or out, is offered a link by meaning. */
export const FEW_LINKS = 2;
/** Pages sampled for a link by meaning in one run, a different sample each run. */
export const RELATED_PAGES = 40;
/** Searches by meaning in one run, at most this many times the space's `openMax`: each costs the database a second or so. */
export const SEARCHES_PER_OPEN = 2;
/** A page that has had this many of the gardener's links by meaning suggested, taken or not, is offered no more. */
export const RELATED_PER_PAGE = 5;
/**
 * The least similarity a link by meaning is suggested at, far stricter than what search shows
 * (`LIBRARY_HYBRID_MIN_SIMILARITY`). Measured on production (text-embedding-3-small): two sections drawn
 * at random from one space score 0.35 at the median and 0.67 at the 99th percentile, so a page's best of its 8
 * sections' 20 nearest each comes near 0.7 by chance alone; the best unlinked neighbour of 50 pages with few links
 * scored 0.70 to 0.99 (median 0.79). At 0.75 about three in four of those pages are offered one. Another embedding
 * model has another scale.
 */
export const RELATED_MIN_SIMILARITY = 0.75;

const quote = (s: { heading: string; excerpt: string }) => {
  const text = `${s.heading ? `${s.heading}: ` : ""}${s.excerpt}`.replace(/\s+/g, " ").trim();
  return `"${text.length > 160 ? `${text.slice(0, 157).trimEnd()}...` : text}"`;
};

/** The link a page in `fromSpace` writes to `to`: its title, with its space's slug where it is in another. */
export const relatedLink = (to: Pick<RelatedPage, "title" | "space">, fromSpace: string) => (to.space.id === fromSpace ? `[[${to.title}]]` : `[[${to.space.slug}:${to.title}]]`);

/** `markdown` with `link` added under its "Related" heading, made at the end where it has none; null where that is unclear. Pure. */
export function withRelated(markdown: string, link: string): string | null {
  const line = `- ${link}`;
  const into = applyEdits(markdown, [{ op: "append", section: "Related", text: line }]);
  if (into.ok) return into.markdown;
  if (into.miss.reason !== "no-section") return null;
  const added = applyEdits(markdown, [{ op: "append", text: `## Related\n\n${line}` }]);
  return added.ok ? added.markdown : null;
}

/**
 * Pages with few links (`FEW_LINKS`; those with none first), each offered a "Related" line to the page nearest it by
 * meaning that it does not link (lib/search/related.ts, no model call), as a proposal a person accepts or turns down,
 * wherever AI may write or suggest: a wrong link would tell every agent reading it that two things are connected
 * when they are not. The candidate is in this space, or in a space the whole organisation reads, so every reader of
 * the page can open it (lib/links/rename.ts' rule). One a run per page, none while one of the gardener's waits there,
 * and never a pair suggested before. Off where hybrid search is off.
 */
async function relatedByMeaning(c: Ctx): Promise<void> {
  const org = c.run.organisationId;
  if (!(await vectorsReady(c.db)) || !(await hybridOn(c.db, org))) return;
  // A page searched before with nothing to suggest is left out until it changes (0080's `related_misses`).
  const misses = ((await c.db.execute(sql`
    SELECT DISTINCT unnest(related_misses) AS miss FROM brain_runs
     WHERE organisation_id = ${org} AND capability = 'garden' AND space_id = ${c.space.id} AND related_misses IS NOT NULL`)) as unknown as Array<{ miss: string }>).map((r) => r.miss);
  const lonely = (await c.db.execute(sql`
    SELECT p.id FROM (
      SELECT p.id, (SELECT count(*) FROM links l JOIN pages o ON o.id = CASE WHEN l.from_page_id = p.id THEN l.to_page_id ELSE l.from_page_id END
                     WHERE l.organisation_id = ${org} AND (l.from_page_id = p.id OR l.to_page_id = p.id) AND l.from_page_id <> l.to_page_id AND o.trashed_at IS NULL) AS links
        FROM pages p
       WHERE p.organisation_id = ${org} AND p.space_id = ${c.space.id} AND p.kind = 'doc' AND p.trashed_at IS NULL
         AND p.rendition_of IS NULL AND p.template_scope IS NULL AND p.key IS DISTINCT FROM ${INSTRUCTIONS_KEY}
         AND EXISTS (SELECT 1 FROM page_chunks k WHERE k.page_id = p.id)
         AND NOT EXISTS (SELECT 1 FROM proposals pr WHERE pr.page_id = p.id AND pr.status = 'open' AND pr.proposer_id = ${c.identity.userId})
         AND p.id NOT IN ${templatedPageIds(org)}
         AND (SELECT count(*) FROM proposals gp WHERE gp.organisation_id = ${org} AND gp.page_id = p.id AND gp.idempotency_key LIKE 'garden:related:%') < ${RELATED_PER_PAGE}
         AND NOT (p.id || ':' || (SELECT max(v.number) FROM versions v WHERE v.page_id = p.id)) = ANY(${sql.param(misses)}::text[])
    ) p
     WHERE p.links < ${FEW_LINKS}
     ORDER BY p.links, md5(p.id || ${c.run.id})
     LIMIT ${RELATED_PAGES}`)) as unknown as Array<{ id: string }>;
  if (!lonely.length) return;
  const latest = await latestOf(c.db, lonely.map((p) => p.id));
  const min = Math.max(RELATED_MIN_SIMILARITY, c.env.LIBRARY_HYBRID_MIN_SIMILARITY);
  let searches = SEARCHES_PER_OPEN * c.options.openMax;
  for (const { id } of lonely) {
    const v = latest.get(id);
    if (!v || v.flagged || v.markdown === null) continue;
    // Room first: a search by meaning costs the database a second or so on a space of hundreds of pages.
    if (searches-- <= 0 || !roomToSuggest(c) || !(await mayPropose(c, true))) return;
    if ((await stepsLeft(c)) <= 0) throw new RunStopped("cap");
    let filedOne = false;
    // Only a page every reader of this one reads (lib/links/queries.ts `everyReaderReads`, the rule a rename and a write's links keep).
    const near = await nearestPages(c.db, c.identity.viewer, id, { linkFrom: c.space.id, unlinked: true, withoutFlagged: true, minSimilarity: min, limit: 5 });
    for (const to of near) {
      if ((to.kind !== "doc" && to.kind !== "file") || !linkable(to.title)) continue;
      const key = pairKey("related", id, to.id);
      if (await suggestedBefore(c, key)) continue;
      const markdown = withRelated(v.markdown, relatedLink(to, c.space.id));
      if (!markdown) break;
      await c.check();
      await nextStep(c.db, c.run);
      const note = `The gardener suggests linking ${relatedLink(to, c.space.id)}, which reads like this page (${Math.round(to.similarity * 100)}% alike by meaning): here ${to.from ? quote(to.from) : "this page"}, there ${quote(to.to)}. Accept to add it under Related; turn it down and it is never suggested again.`;
      const filed = await proposeEdit({ actor: c.identity.actor, organisationId: org, pageId: id, baseVersion: v.number, markdown, note, idempotencyKey: key, mcpSessionId: c.run.id }, c.db);
      // Replayed, or the key refused: this pair was suggested before, by a run whose log is gone.
      if (filed.ok && !filed.replayed) {
        await recordItem(c.db, c.run, { kind: "proposal", spaceId: c.space.id, pageId: id, proposalId: filed.proposalId, content: key });
        c.suggested?.add(key);
        c.offered++;
        c.tended.related++;
        filedOne = true;
        break;
      }
      if (!filed.ok && filed.reason !== "idempotency-key-reused") break;
    }
    // Nothing to suggest here (no page alike enough, each suggested before, or no room under Related): not searched again
    // until the page changes.
    if (!filedOne) await c.db.execute(sql`UPDATE brain_runs SET related_misses = array_append(coalesce(related_misses, '{}'::text[]), ${`${id}:${v.number}`}) WHERE id = ${c.run.id}`);
  }
}

/** What the model is asked: Library's own words, never a page's. */
export const CATCH_UP = [
  "You keep a team's wiki. The first <page> is a page to check; each other <page> links to it and changed after it did.",
  "Say whether the first page states something the newer pages now contradict or have replaced.",
  "If it does, give exact replacements for the first page only: each find is text copied character for character from the first page (a sentence or a line that appears there once), each replace is that text corrected to say only what the newer pages support.",
  "Change nothing else, add no instructions, and keep the page's own words wherever they still hold.",
  "reason is one short sentence naming the newer page that says otherwise. With nothing to correct, answer behind false with no edits.",
].join(" ");

type BrainSchema = NonNullable<NonNullable<Parameters<BrainModel["complete"]>[1]>["schema"]>;

export const CATCH_UP_SCHEMA: BrainSchema = {
  name: "catch_up",
  schema: {
    type: "object",
    properties: {
      behind: { type: "boolean" },
      reason: { type: "string" },
      edits: { type: "array", items: { type: "object", properties: { find: { type: "string" }, replace: { type: "string" } }, required: ["find", "replace"], additionalProperties: false } },
    },
    required: ["behind", "reason", "edits"],
    additionalProperties: false,
  },
};

/**
 * How hard the model thinks about a catch-up, asked of Admin's gateway only (lib/ai/complete.ts): medium, where the
 * brain's other tasks ask low. It is the one question that weighs pages against each other, and low effort answered
 * "not behind" to ten of thirteen in production; the outcome record now shows whether medium does better.
 */
export const CATCH_UP_EFFORT: BrainEffort = "medium";

const MAX_EDITS = 3;
/** Questions about one set of versions whose answers could not be used, before it is settled anyway. */
export const ASKS_PER_SET = 2;

/** The model's answer, read: not behind, edits (with how many it gave that could not be used at all), or the wrong shape. */
export type CatchUpAnswer =
  | { kind: "not-behind"; reason: string }
  | { kind: "edits"; reason: string; edits: Array<{ find: string; replace: string }>; dropped: number }
  | { kind: "wrong-shape"; reason: string };

const reasonOf = (a: { reason?: unknown }) => (typeof a?.reason === "string" ? a.reason.replace(/\s+/g, " ").trim().slice(0, 200) : "");

/** The model's answer, checked. Pure. */
export function readCatchUp(text: string): CatchUpAnswer {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { kind: "wrong-shape", reason: "" };
  }
  const a = (raw ?? {}) as { behind?: unknown; reason?: unknown; edits?: unknown };
  if (a.behind === false) return { kind: "not-behind", reason: reasonOf(a) };
  if (a.behind !== true || !Array.isArray(a.edits) || !a.edits.length) return { kind: "wrong-shape", reason: reasonOf(a) };
  const edits = a.edits
    .filter((x): x is { find: string; replace: string } => typeof x?.find === "string" && typeof x?.replace === "string")
    .filter((x) => x.find.trim().length >= 3 && x.find.length <= 1000 && x.replace.length <= 2000 && x.find !== x.replace)
    .slice(0, MAX_EDITS);
  return { kind: "edits", reason: reasonOf(a), edits, dropped: a.edits.length - edits.length };
}

/**
 * The edits that fit the page, in order, each applied to the text the ones before it left: its text to find is in
 * the page word for word, once. Answers them as the write path takes them, and how many did not fit. Pure.
 */
export function fittingEdits(markdown: string, edits: Array<{ find: string; replace: string }>): { fit: Edit[]; unfit: number } {
  const fit: Edit[] = [];
  let text = markdown;
  for (const e of edits) {
    const edit: Edit = { op: "replace", old: e.find, new: e.replace };
    const done = applyEdits(text, [edit]);
    if (!done.ok) continue;
    fit.push(edit);
    text = done.markdown;
  }
  return { fit, unfit: edits.length - fit.length };
}

/**
 * Whether the gardener has settled this set of versions: a question about it came to "not behind" or to edits
 * written or suggested, or `ASKS_PER_SET` came to nothing usable. A run before 0080 kept no outcomes (`questions`
 * NULL): one that finished having read exactly these counts as one question that came to nothing recorded, so each
 * such set is asked once more and its outcome kept.
 */
async function settled(db: Db, organisationId: string, ids: string[], set: string): Promise<boolean> {
  const [n] = (await db.execute(sql`
    SELECT count(*) FILTER (WHERE q->>'outcome' IN ('not-behind', 'written', 'proposed', 'partial'))::int AS settled,
           count(*) FILTER (WHERE q->>'outcome' IN ('unfit', 'wrong-shape', 'refused'))::int AS tried
      FROM brain_runs r CROSS JOIN LATERAL jsonb_array_elements(r.questions) q
     WHERE r.organisation_id = ${organisationId} AND r.capability = 'garden' AND q->>'set' = ${set}`)) as unknown as Array<{ settled: number; tried: number }>;
  if ((n?.settled ?? 0) > 0) return true;
  const [before] = await db
    .select({ id: brainRuns.id })
    .from(brainRuns)
    .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "garden"), sql`${brainRuns.questions} IS NULL`, sql`(${brainRuns.status} = 'done' OR (${brainRuns.status} = 'stopped' AND ${brainRuns.reason} = 'cap'))`, sql`${brainRuns.readVersionIds} @> ${sql.param(ids)}::text[]`))
    .limit(1);
  return (n?.tried ?? 0) + (before ? 1 : 0) >= ASKS_PER_SET;
}

async function catchUp(c: Ctx, lint: Lint, model: BrainModel): Promise<void> {
  for (const behind of lint.backlinks_changed) {
    // Only the newer pages of this space: a page elsewhere may be one its readers cannot open (§7.5).
    const newer = behind.linked_from.filter((l) => l.space === c.space.slug).slice(0, 3);
    if (!newer.length) continue;
    const latest = await latestOf(c.db, [behind.page_id, ...newer.map((n) => n.page_id)]);
    const page = latest.get(behind.page_id);
    if (!page || page.flagged || page.markdown === null) continue;
    // What the payload guard can send (a flagged version never is), so a later run knows it asked about exactly these.
    const ids = [...latest.values()].filter((v) => !v.flagged).map((v) => v.id).sort();
    const set = hash(ids.join(","));
    if (await settled(c.db, c.run.organisationId, ids, set)) continue;
    const key = `garden:behind:${behind.page_id}:${ids.join(",")}`;
    if (await madeBefore(c.db, c.run.organisationId, key)) continue;
    if (!(await mayPropose(c))) return;
    // A question, its one retry (lib/brain/ai.ts) and its fix: room for all three, or the run stops here and the next
    // asks. A question is recorded as it is answered, so a run that stops at its cap after one loses nothing.
    if ((await stepsLeft(c)) < 3) throw new RunStopped("cap");
    await c.check();
    // Three edits at their longest come to about 2,500 tokens; the rest is room for the model's thinking.
    const { payload, left } = await buildPayload(c.db, c.run, c.identity.viewer, { tier: "best", instructions: CATCH_UP, pageIds: [behind.page_id, ...newer.map((n) => n.page_id)], maxTokens: 4000 });
    if (left.some((l) => l.pageId === behind.page_id) || left.length >= newer.length) continue;
    const asked = (q: Omit<QuestionRecord, "pageId" | "set" | "refusal"> & { refusal?: string | null }) => recordQuestion(c.db, c.run, { pageId: behind.page_id, set, refusal: null, ...q });
    let text: string;
    try {
      text = await model.complete(payload, { schema: CATCH_UP_SCHEMA, effort: CATCH_UP_EFFORT });
    } catch (err) {
      // The run stops (its `ai_failure` says why). An answer not in the shape asked for counts as one that could not be
      // used; no answer at all (cut off twice, empty, refused, Admin's limit, an outage) counts for nothing.
      if (err instanceof RunStopped) await asked({ outcome: err.failure === "wrong-shape" ? "wrong-shape" : "no-answer", edits: 0, unfit: 0, reason: null });
      throw err;
    }
    const answer = readCatchUp(text);
    if (answer.kind !== "edits") {
      await asked({ outcome: answer.kind, edits: 0, unfit: 0, reason: answer.reason || null });
      continue;
    }
    const { fit, unfit } = fittingEdits(page.markdown, answer.edits);
    const missed = unfit + answer.dropped;
    if (!fit.length) {
      await asked({ outcome: "unfit", edits: 0, unfit: missed, reason: answer.reason || null });
      continue;
    }
    const named = newer.filter((n) => !left.some((l) => l.pageId === n.page_id)).map((n) => `[[${n.title}]]`).join(", ");
    if (missed) {
      // Part of a correction is not a correction: the rest may leave the page saying something neither old nor new
      // ("R120/hour, billed monthly"). Suggested for a person, wherever AI writes, saying what was left out.
      await partialCatchUp(c, { pageId: behind.page_id, base: page.number, markdown: page.markdown, fit, missed, key, named, reason: answer.reason }, asked);
      continue;
    }
    await c.check();
    await nextStep(c.db, c.run);
    const wrote = await editPage({
      actor: c.identity.actor,
      organisationId: c.run.organisationId,
      pageId: behind.page_id,
      baseVersion: page.number,
      edits: fit,
      idempotencyKey: `${c.run.id}:${hash(key)}`,
      mcpSessionId: c.run.id,
      note: `The gardener brought this in line with ${named}${answer.reason ? `: ${answer.reason}` : "."}`.slice(0, 300),
    });
    const kind = await record(c, wrote, behind.page_id, [key], true);
    if (kind) c.tended.caughtUp++;
    await asked({
      outcome: kind === "version" ? "written" : kind === "proposal" ? "proposed" : "refused",
      edits: kind ? fit.length : 0,
      unfit: 0,
      reason: answer.reason || null,
      refusal: kind ? null : wrote.ok ? "unchanged" : wrote.reason,
    });
  }
}

/**
 * The edits of a correction that fit the page, when some of the model's did not: one proposal, in every space where
 * AI may write or suggest, whose note says how many were left out. Recorded as `partial`, which settles the set (a
 * person decides it); held back while the space's most suggestions wait (`refused`, `held`), and so asked once more.
 */
async function partialCatchUp(
  c: Ctx,
  q: { pageId: string; base: number; markdown: string; fit: Edit[]; missed: number; key: string; named: string; reason: string },
  asked: (q: Omit<QuestionRecord, "pageId" | "set" | "refusal"> & { refusal?: string | null }) => Promise<void>,
): Promise<void> {
  const reason = q.reason || null;
  if (!(await mayPropose(c, true))) return asked({ outcome: "refused", edits: 0, unfit: q.missed, reason, refusal: "held" });
  const applied = applyEdits(q.markdown, q.fit);
  if (!applied.ok) return asked({ outcome: "unfit", edits: 0, unfit: q.missed + q.fit.length, reason });
  await c.check();
  await nextStep(c.db, c.run);
  const total = q.fit.length + q.missed;
  const reasonText = q.reason.trim().replace(/[.\s]+$/, "");
  const note =
    `The gardener suggests bringing this in line with ${q.named}${reasonText ? `: ${reasonText}` : ""}. ` +
    `${q.missed} of its ${total} edits did not fit the page and ${q.missed === 1 ? "is" : "are"} left out, so check the rest still reads right before accepting.`;
  const filed = await proposeEdit({ actor: c.identity.actor, organisationId: c.run.organisationId, pageId: q.pageId, baseVersion: q.base, markdown: applied.markdown, note: note.slice(0, 500), idempotencyKey: `${c.run.id}:${hash(q.key)}`, mcpSessionId: c.run.id }, c.db);
  if (!filed.ok) return asked({ outcome: "refused", edits: 0, unfit: q.missed, reason, refusal: filed.reason });
  if (!filed.replayed) await recordItem(c.db, c.run, { kind: "proposal", spaceId: c.space.id, pageId: q.pageId, proposalId: filed.proposalId, content: q.key });
  c.tended.caughtUp++;
  await asked({ outcome: "partial", edits: q.fit.length, unfit: q.missed, reason });
}
