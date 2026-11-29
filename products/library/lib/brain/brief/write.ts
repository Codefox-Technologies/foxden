/**
 * Writing a briefing (B4): one run of the brain for one client space and, when there is one, one
 * meeting, before it or on demand.
 *
 * 1. **Runs only where it may:** briefings on for the organisation and the space (`whyOff`), AI on and served (with AI
 *    off, or Admin holding no AI key, no page is written: the briefing waits), an identity to act as, and the space's type letting AI write or suggest (where AI only reads, nothing is made).
 * 2. **The facts first, without AI** (./assemble.ts as the identity, for every reader of the space: the call pages
 *    and what changed, nothing of the rooms or the sent record; ./render.ts): one page per meeting and space,
 *    keyed (`briefings/<meeting>`, or `briefings/latest` when no meeting is in sight), under the space's Briefings
 *    folder (keyed too), written as the identity on channel `mcp` under the run's session, through the functions MCP's
 *    own tools call: a version where AI writes, a proposed page (0060) or a suggestion where it only suggests. A re-run
 *    updates the page, merged against what the brain last wrote there, so a person's own lines are kept; where a
 *    person changed the very lines the brain changes, the page is left as they made it, and the run says so.
 * 3. **Then, with AI, what to cover:** a short list built from the facts page (and, first, the space's overview page
 *    where it has one, H6), read again as the identity through the payload guard (lib/brain/context.ts), each point
 *    citing pages the facts cite or the overview; written as the page's next version. Where AI only suggests, no model is asked: the page it would read is not there until a
 *    person accepts it.
 *
 * Capped per run (the folder, the facts, the call to the model and the points are a step each), and one run per slot:
 * a meeting at its start time, or a minute of someone asking.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { aiWaits } from "@/lib/ai/status";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { brainFiledTexts, pages, versions } from "@/lib/db/schema";
import { createDocPage } from "@/lib/mcp/save";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { KeyTakenError } from "@/lib/pages/keys";
import { pageProposalPath, proposeNewPage } from "@/lib/proposals/new-page";
import { aiReachIn, spaceForAiWrite } from "@/lib/write/access";
import { markUntrusted } from "@/lib/write/untrusted";
import { writeOrPropose } from "@/lib/write/write";
import { brainModel, type ModelDeps } from "../ai";
import { overviewPages } from "../page/key";
import { buildPayload } from "../context";
import { brainAgentIds, brainIdentity, type IdentityDeps } from "../identity";
import { ownTextBefore, refile, same } from "../refile";
import { beginRun, finishRun, nextStep, recordItem, RunStopped, type Run } from "../runs";
import { briefOptions, OFF_WORDS, orgSwitch, whyOff } from "../settings";
import { assembleBriefing, type BriefMeeting, type Briefing, type Cite } from "./assemble";
import { BRIEFINGS_FOLDER_KEY, briefingKey, briefingTitle, holdsOutsideText, renderBriefing, type Cover } from "./render";

export interface BriefDeps extends IdentityDeps, ModelDeps {
  env?: Env;
  now?: Date;
}

export type BriefOutcome =
  | {
      status: "made";
      runId: string;
      key: string;
      /** The page, where AI writes here; null while it waits as a proposed page. */
      pageId: string | null;
      version: number | null;
      /** Where a person accepts it, where AI only suggests here. */
      proposalId: string | null;
      reviewPath: string | null;
      /** Whether its "what to cover" was written, and why not. */
      cover: "written" | "ai-off" | "suggest-only" | "stopped" | "none";
      /** Why the page was left as a person made it, when it was. */
      kept: "person-edited" | null;
      briefing: Briefing;
    }
  | {
      status: "skipped";
      why: "switched-off" | "space-off" | "ai-off" | "identity" | "unreadable" | "read-only" | "ran" | "stopped";
      words: string;
      key: string;
      /** For `ran`: the page the run already made, when it is a page. */
      pageId?: string | null;
    };

const NOTE = "A briefing, from the brain.";
const FOLDER_TEXT = "Briefings for meetings, made before each one and when someone who edits this space asks: the last calls and what changed. What was sent, read and asked is in the live briefing, for the people who may see the rooms.\n";

const SUGGEST_ONLY = "Not written: AI may only suggest changes in this space, so no AI writes what to cover here.";

type Identity = Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>;

async function keyed(db: Db, spaceId: string, key: string): Promise<{ id: string } | null> {
  const [row] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, key), isNull(pages.trashedAt)));
  return row ?? null;
}

/** The space's briefings folder, found by its key, or made where AI writes; null where it only suggests and there is none. */
async function folderIn(db: Db, run: Run, identity: Identity, spaceId: string, title: string, mayWrite: boolean): Promise<string | null> {
  const found = await keyed(db, spaceId, BRIEFINGS_FOLDER_KEY);
  if (found || !mayWrite) return found?.id ?? null;
  await nextStep(db, run);
  try {
    const made = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId: null, title, markdown: FOLDER_TEXT, idempotencyKey: `${run.id}:${spaceId}:folder`, mcpSessionId: run.id, note: NOTE, pageKey: BRIEFINGS_FOLDER_KEY });
    if (!made.ok) return null;
    await recordItem(db, run, { kind: "version", spaceId, pageId: made.pageId, content: FOLDER_TEXT });
    return made.pageId;
  } catch (err) {
    if (err instanceof KeyTakenError) return (await keyed(db, spaceId, BRIEFINGS_FOLDER_KEY))?.id ?? null;
    throw err;
  }
}

/** The page's latest version. */
async function latestOf(db: Db, pageId: string) {
  const [latest] = await db.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1);
  return latest ?? null;
}

/** Remembers the brain's own text for the page (0100, `brain_filed_texts`): what its next write is merged against. */
async function remember(db: Db, organisationId: string, pageId: string, markdown: string): Promise<void> {
  await db
    .insert(brainFiledTexts)
    .values({ organisationId, pageId, filedMarkdown: markdown })
    .onConflictDoUpdate({ target: brainFiledTexts.pageId, set: { filedMarkdown: markdown, updatedAt: new Date() } });
}

type Written = { pageId: string | null; version: number | null; proposalId: string | null; reviewPath: string | null; kept: "person-edited" | null };

/**
 * Writes `markdown` as the briefing's next text: a new page, or the page's next version, what changed since the brain's
 * own last text applied to the page as it stands (lib/brain/refile.ts), or (where AI suggests) a proposed page or a
 * suggestion. A step, recorded on the run.
 */
async function writeBriefing(db: Db, run: Run, identity: Identity, at: { spaceId: string; slug: string; key: string; title: string; folder: string }, markdown: string, step: string, outside: boolean): Promise<Written | { refused: string }> {
  const { organisationId } = run;
  const space = await spaceForAiWrite(db, at.spaceId);
  if (!space) return { refused: "no-space" };
  const reach = aiReachIn(space, identity.userId);
  const idempotencyKey = `${run.id}:${at.spaceId}:${step}`;
  const page = await keyed(db, at.spaceId, at.key);
  if (!page) {
    const parentId = await folderIn(db, run, identity, at.spaceId, at.folder, reach === "write");
    await nextStep(db, run);
    if (reach === "write") {
      try {
        const made = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId: at.spaceId, parentId, title: at.title, markdown, idempotencyKey, mcpSessionId: run.id, note: NOTE, pageKey: at.key });
        if (!made.ok) return { refused: made.reason };
        if (outside) await markUntrusted(db, { organisationId, pageId: made.pageId, version: made.version }, "other");
        await recordItem(db, run, { kind: "version", spaceId: at.spaceId, pageId: made.pageId, content: markdown });
        await remember(db, organisationId, made.pageId, markdown);
        return { pageId: made.pageId, version: made.version, proposalId: null, reviewPath: null, kept: null };
      } catch (err) {
        if (err instanceof KeyTakenError) return { refused: "busy" };
        throw err;
      }
    }
    const proposed = await proposeNewPage({ actor: identity.actor, viewer: identity.viewer, spaceId: at.spaceId, parentId, title: at.title, markdown, note: NOTE, pageKey: at.key, idempotencyKey, mcpSessionId: run.id });
    if (!proposed.ok) return { refused: proposed.reason };
    if (!proposed.unchanged) await recordItem(db, run, { kind: "page-proposal", spaceId: at.spaceId, proposalId: proposed.proposalId, content: markdown });
    return { pageId: null, version: null, proposalId: proposed.proposalId, reviewPath: pageProposalPath(at.slug, proposed.proposalId), kept: null };
  }

  const latest = await latestOf(db, page.id);
  if (!latest) return { refused: "no-version" };
  const live = latest.markdown ?? "";
  // The brain's own last text for the page, never a version it merged a person's lines into: remembered (0100), or, for
  // a briefing from before, worked out from the page's first versions that are all the brain's own.
  const [kept] = await db.select({ markdown: brainFiledTexts.filedMarkdown }).from(brainFiledTexts).where(eq(brainFiledTexts.pageId, page.id));
  const filed = kept?.markdown ?? (await ownTextBefore(db, page.id, { actorId: identity.userId, ids: await brainAgentIds(db, organisationId) }));
  // Every change that fits goes onto the page; a passage a person rewrote that the brain changes too stays theirs.
  const next = refile(filed, live, markdown);
  const person = next.clashed !== null ? ("person-edited" as const) : null;
  if (same(live, next.merged)) {
    if (filed !== null && !person) await remember(db, organisationId, page.id, markdown);
    return { pageId: page.id, version: latest.number, proposalId: null, reviewPath: null, kept: person };
  }
  await nextStep(db, run);
  const wrote = await writeOrPropose({ actor: identity.actor, organisationId, pageId: page.id, baseVersion: latest.number, markdown: next.merged, channel: "mcp", idempotencyKey, mcpSessionId: run.id, note: NOTE });
  if (!wrote.ok) return { refused: wrote.reason };
  if (wrote.outcome === "proposed") {
    await recordItem(db, run, { kind: "proposal", spaceId: at.spaceId, pageId: page.id, proposalId: wrote.proposalId, content: next.merged });
    return { pageId: page.id, version: latest.number, proposalId: wrote.proposalId, reviewPath: null, kept: person };
  }
  if (wrote.outcome !== "unchanged") {
    if (outside) await markUntrusted(db, { organisationId, pageId: page.id, version: wrote.version }, "other");
    await recordItem(db, run, { kind: "version", spaceId: at.spaceId, pageId: page.id, content: next.merged });
  }
  // Remembered only once all of it is on the page: a passage left as a person made it is said again by the next run.
  if (!person) await remember(db, organisationId, page.id, markdown);
  // A clash with what a person is typing now is the write path's to show them: the version is saved all the same.
  if (wrote.outcome === "clash") return { pageId: page.id, version: latest.number, proposalId: null, reviewPath: null, kept: "person-edited" };
  return { pageId: page.id, version: wrote.version, proposalId: null, reviewPath: null, kept: person };
}

/** Said to the model: Library's own words, never a page's. */
const COVER_INSTRUCTIONS = [
  "You help a person prepare for a meeting with a client. The page you are given is a briefing of facts: the meeting, the last calls' decisions and actions, and what changed since.",
  "Write at most four short points on what to cover in the meeting, built only from the lines of that page. Never add a fact the page does not state; leave a point out rather than guess.",
  "For each point, list in pages the ids of the pages whose lines it rests on: each line's link names its page as /p/<id>.",
].join("\n");

/** Said with it where the space has an overview page (H6): what to cover starts from where things stand. */
const OVERVIEW_FIRST =
  "The first page given, before the briefing, is the overview kept for them: where things stand, who decides, what they asked for, what was proposed and what is open. Start from it: a point may list its id beside the briefing's pages it rests on, never alone.";

const COVER_SCHEMA = {
  name: "briefing_points",
  schema: {
    type: "object",
    properties: {
      points: {
        type: "array",
        maxItems: 4,
        items: { type: "object", properties: { text: { type: "string" }, pages: { type: "array", items: { type: "string" } } }, required: ["text", "pages"], additionalProperties: false },
      },
    },
    required: ["points"],
    additionalProperties: false,
  },
};

/** Every page the page cites, by id (the calls and what changed): a point may rest only on these. */
function citedPages(b: Briefing): Map<string, Cite> {
  const out = new Map<string, Cite>();
  const add = (c: Cite | null) => {
    if (c && !out.has(c.pageId)) out.set(c.pageId, c);
  };
  b.calls.forEach((c) => add(c.cite));
  b.changed.forEach((c) => add(c.cite));
  return out;
}

/** The model's points, kept only where each rests on a page the facts cite (with `also`, the overview, beside it) and says something; null for no answer. */
export function readCover(answer: string, b: Briefing, also: Cite[] = []): Cover | null {
  let raw: unknown;
  try {
    raw = JSON.parse(answer);
  } catch {
    return null;
  }
  if (!Array.isArray((raw as { points?: unknown })?.points)) return null;
  const cited = citedPages(b);
  for (const c of also) if (!cited.has(c.pageId)) cited.set(c.pageId, c);
  const points = (raw as { points: unknown[] }).points;
  const kept: Array<{ text: string; cites: Cite[] }> = [];
  for (const p of points.slice(0, 4)) {
    const text = typeof (p as { text?: unknown })?.text === "string" ? (p as { text: string }).text.trim() : "";
    const ids = Array.isArray((p as { pages?: unknown })?.pages) ? (p as { pages: unknown[] }).pages.filter((x): x is string => typeof x === "string") : [];
    const cites = [...new Set(ids)].flatMap((id) => (cited.has(id) ? [cited.get(id)!] : []));
    // A point rests on at least one page the facts cite: the overview may stand beside it, never alone (H6), so
    // forgetting a call the facts cite always finds the point.
    if (text && cites.some((c) => !also.some((a) => a.pageId === c.pageId))) kept.push({ text, cites });
  }
  return { points: kept };
}

/**
 * One briefing for one client space: the facts, then what to cover. `slot` keys the run, so a meeting is briefed once
 * at each start time it has, and a person asking twice in a minute gets the one briefing.
 */
export async function briefSpace(db: Db, input: { organisationId: string; spaceId: string; meeting: BriefMeeting | null; slot: string }, deps: BriefDeps = {}): Promise<BriefOutcome> {
  const e = deps.env ?? env();
  const now = deps.now ?? new Date();
  const { organisationId, spaceId } = input;
  const key = briefingKey(input.meeting?.id ?? null);
  const off = await whyOff(db, organisationId, "brief", spaceId, e);
  if (off) return { status: "skipped", why: off, words: OFF_WORDS[off], key };
  // Briefings need no model to be a page, but a facts-only page the brain never wrote would read as its work: with AI off
  // or waiting for a key in Admin, nothing is written.
  if (await aiWaits({ env: e, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) })) return { status: "skipped", why: "ai-off", words: OFF_WORDS["ai-off"], key };
  const identity = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
  if (!identity.ok) return { status: "skipped", why: "identity", words: identity.words, key };
  const space = await spaceForAiWrite(db, spaceId);
  if (!space || space.kind === "mirrored" || aiReachIn(space, identity.userId) === "read") {
    return { status: "skipped", why: "read-only", words: "AI only reads in this kind of space, so the brain writes no briefing here. A manager decides what AI may do in each kind of space, under Settings, Space types.", key };
  }
  // The page is in the space, read by all its readers: assembled for them, so nothing of the rooms is in it.
  const facts = await assembleBriefing(db, identity.viewer, spaceId, { meeting: input.meeting, now, everyReader: true });
  if (!facts) return { status: "skipped", why: "unreadable", words: "The brain's agent cannot open this space: a manager adds it as a member, or opens the space to the organisation.", key };

  const switchRow = await orgSwitch(db, organisationId, "brief");
  const run = await beginRun(db, { organisationId, capability: "brief", slot: input.slot, actorId: identity.userId, spaceId, cap: switchRow.cap });
  if (!run) return { status: "skipped", why: "ran", words: "This briefing was just made: open it in the space's Briefings.", key, pageId: (await keyed(db, spaceId, key))?.id ?? null };

  const options = briefOptions(switchRow.options);
  const { timeZone } = await organisationDefaults(db, organisationId);
  const model = brainModel(db, run, { env: e, fetchImpl: deps.fetchImpl });
  const writes = aiReachIn(space, identity.userId) === "write";
  const first: Cover | null = writes ? null : { none: SUGGEST_ONLY };
  const at = { spaceId, slug: facts.space.slug, key, title: briefingTitle(facts, timeZone), folder: options.folder };
  const outside = holdsOutsideText(facts);
  let cover: Extract<BriefOutcome, { status: "made" }>["cover"] = writes ? "none" : "suggest-only";
  let written: Written | null = null;
  try {
    const wrote = await writeBriefing(db, run, identity, at, renderBriefing(facts, { timeZone, cover: first }), "facts", outside);
    if ("refused" in wrote) {
      await finishRun(db, run, "failed", wrote.refused.replace(/[^a-z0-9-]/g, "-").slice(0, 80) || "refused");
      return { status: "skipped", why: "read-only", words: `The briefing could not be written here (${wrote.refused}).`, key };
    }
    written = wrote;
    // What to cover: only from the facts page itself, read again as the identity, and only where it is a page.
    if (first === null && wrote.pageId && wrote.version && !wrote.kept && !wrote.proposalId) {
      // H6: where the space has an overview page, it goes first, and what to cover starts from it.
      const overview = (await overviewPages(db, organisationId, [spaceId])).get(spaceId) ?? null;
      // Four short points come to a few hundred tokens; the rest is room for the model's thinking (lib/brain/ai.ts).
      const { payload, left, read } = await buildPayload(db, run, identity.viewer, {
        tier: "best",
        instructions: overview ? `${COVER_INSTRUCTIONS}\n${OVERVIEW_FIRST}` : COVER_INSTRUCTIONS,
        pageIds: overview ? [overview.id, wrote.pageId] : [wrote.pageId],
        maxTokens: 2000,
      });
      if (!left.some((l) => l.pageId === wrote.pageId)) {
        const answer = await model.complete(payload, { schema: COVER_SCHEMA });
        const kept = read.find((r) => r.pageId === overview?.id);
        const points = readCover(answer, facts, kept ? [{ pageId: kept.pageId, title: kept.title, kind: kept.kind, version: kept.version, linked: true }] : []);
        const again = points && (await writeBriefing(db, run, identity, at, renderBriefing(facts, { timeZone, cover: points }), "cover", outside));
        if (again && !("refused" in again)) {
          written = again;
          cover = "written";
        }
      }
    }
  } catch (err) {
    if (!(err instanceof RunStopped)) {
      await finishRun(db, run, "failed", "error");
      throw err;
    }
    cover = "stopped";
    await finishRun(db, run, "stopped", err.reason);
    if (!written) return { status: "skipped", why: "stopped", words: err.reason === "cap" ? "The briefing stopped at its cap before it was written: a manager can raise it in Settings, Brain." : `The briefing stopped before it was written (${err.reason}).`, key };
    return { status: "made", runId: run.id, key, ...written, cover, briefing: facts };
  }
  await finishRun(db, run, "done", written?.kept ?? null);
  return { status: "made", runId: run.id, key, ...written!, cover, briefing: facts };
}
