/**
 * Keeping a space's overview page (H6): one run of the brain for one space of a type
 * for one outside party, after a call is filed there, after one of its versions is sent, after one of its deals moves
 * stage in Fennec (the deal-stage moment, H12), once a day where anything changed, or when someone who edits the space
 * asks. Every one of those queues a job (`queuePage`); the run is the worker's, never a request's, so no model call
 * waits on a page view or an MCP call.
 *
 * 1. **Runs only where it may:** overview pages on for the organisation and the space, AI on (`whyOff`), an identity to
 *    act as, a type for one outside party, and a space the brain can file in (`brainFiling`: a version where AI writes
 *    and its agent edits, a proposed page or a proposal where it may only suggest). One run per space at a time, at
 *    most one per `PAGE_FLOOR_MS`, capped by the run's steps (the model, the page, the proposal).
 * 2. **The facts first, without AI** (./assemble.ts): the timeline, the sources and Fennec's stage, read as the agent
 *    for every reader of the page.
 * 3. **Then the model, for sections 1 to 5**, from a payload of the sources (the newest calls, the versions sent, what
 *    changed since the page was last kept) and, after the first time, the page itself, through the payload guard
 *    (lib/brain/context.ts) and the one door (lib/brain/ai.ts): `best`, at most `PAGE_MAX_TOKENS`, the door's low
 *    effort. **The first time it reads broadly** (./assemble.ts `PAGE_FIRST`: up to 40 pages, a shorter cut of each,
 *    `FIRST_CHARS` in all, medium effort, `PAGE_FIRST_TOKENS`). The payload says who we are and what kind of source
 *    each page is, as typed facts. A claim is kept only where it cites a page the payload carried, names none of our
 *    own people as theirs, quotes an ask only from their side and a proposal only from what reached them (./render.ts
 *    `readAnswer`); what was left out is counted in the run's log. Its page is read again just before the write, so a
 *    call forgotten meanwhile is not cited.
 *
 * **A page in the form earlier** (its lines ending `(from [Title, vN](...); checked <day>)`) is written
 * again once: the next run that finds one of the brain's own lines in that form (`isLegacyLine`) in the first five
 * sections reads as the first time and rewrites the brain's own lines of every section, in the numbered form. A
 * person's lines stay where they are, in the form they wrote; what a person turned down is not written back. If the
 * model does not answer, the page keeps its old lines (they still resolve) and the next run tries again. The same
 * goes for a page whose first write the model did not answer ("Not written yet: the model did not answer"): the next
 * run is its first reading, broad, not a reading of what changed since.
 * 4. **Written through the functions MCP's tools call**, as the agent, on channel `mcp` under the run's session: the
 *    first time a page keyed `overview` at the space's top, marked internal (a room refuses it) and as holding outside
 *    words; afterwards the brain's own lines of the status, "Where it stands", the timeline and the sources as a
 *    version, and anything new or corrected in the four sections between as a proposal, even where AI edits save at
 *    once. A person's line is never changed (./render.ts). Where AI only suggests, all of it is one proposal.
 */
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format";
import { env, type Env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainCallPages, brainDealMoves, brainRuns, jobOutbox, organisations, outsideSends, pageProposals, pages, proposalChanges, proposals, roomItems, roomPublications, shares, spaces, spaceTypes, users, versions } from "@/lib/db/schema";
import { mentionTargets } from "@/lib/graph/suggestions";
import { linkFor } from "@/lib/links/mentions";
import { everyReaderReads } from "@/lib/links/queries";
import { createDocPage } from "@/lib/mcp/save";
import { organisationDefaults } from "@/lib/notifications/defaults";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { deliverable } from "@/lib/outsiders/deliver";
import { classifyPage } from "@/lib/pages/classification";
import { KeyTakenError } from "@/lib/pages/keys";
import { OVERVIEW_KEY, overviewPages } from "./key";
import { getPage } from "@/lib/pages/queries";
import { proposeNewPage } from "@/lib/proposals/new-page";
import { proposeEdit, withdrawProposal } from "@/lib/proposals/write";
import { workspaceName } from "@/lib/settings/workspace";
import { canEditPages, getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";
import { forOneParty } from "@/lib/spaces/types";
import { markUntrusted } from "@/lib/write/untrusted";
import { writeOrPropose } from "@/lib/write/write";
import { brainModel, type ModelDeps } from "../ai";
import { buildPayload, type PayloadFact, type PayloadPage } from "../context";
import { brainIdentity, type IdentityDeps } from "../identity";
import { brainFiling, brainFilingWords } from "../listen/may-file";
import { momentOnSince } from "../moments/receive";
import { beginRun, contentHash, finishRun, nextStep, recordItem, recordQuestion, RUN_LEASE_MS, RunStopped, type Run } from "../runs";
import { brainsOwn, fromBrainProposals, type Brain, type FromProposals } from "../whose";
import { OFF_WORDS, orgSwitch, pageOptions, whyOff, type OffReason } from "../settings";
import { assembleOverview, movesOf, type FactsDeps, type OverviewFacts } from "./assemble";
import {
  claimOf,
  composeOverview,
  droppedWords,
  EMPTY,
  isLegacyLine,
  lineBody,
  lineWords,
  NO_TIMELINE,
  NOT_YET,
  numbersOn,
  OVERVIEW_SCHEMA,
  parsePage,
  readAnswer,
  readTemplate,
  SECTIONS,
  STATUS_PREFIX,
  statusDays,
  withoutDays,
  type AiSections,
  type Claim,
  type Dropped,
  type Owner,
  type Section,
  type SectionLines,
  type SectionProposals,
  type Us,
  isDealLine,
  isWonLine,
  WON_PREFIX,
  wonDeal,
} from "./render";

export const PAGE_JOB = "library.deliver.brain.page" as const;
/** The least time between two runs in one space: triggers inside it are one run, at its end. */
export const PAGE_FLOOR_MS = 15 * 60_000;
/** The scheduled refresh's least gap in one space. */
export const PAGE_DAILY_MS = 24 * 60 * 60_000;
/** The most spaces one sweep queues in one organisation; the rest wait for the next sweep. */
export const PAGE_SWEEP_MAX = 20;
/** The most spaces one sweep looks at in one organisation, those kept longest ago first: a later sweep looks at the rest. */
export const PAGE_SWEEP_SCAN = 50;
/** The most runs one organisation's overview pages start in an hour, however many calls are filed (a load of past calls). */
export const PAGE_ORG_HOURLY = 20;
/** Five short sections come to a few thousand tokens at most; the rest is room for the model's thinking (lib/brain/ai.ts). */
export const PAGE_MAX_TOKENS = 4000;
/**
 * The first time (and for a page written again), the model weighs up to forty pages and whose words each holds, at
 * medium effort, so it is given more room to think before it writes. A cut-off answer is asked once more with twice
 * this, which Foxden Admin holds to the most it allows one of Library's calls (8,192); the two calls' patience
 * together (lib/ai/complete.ts `deadlineMs`: four minutes, then five) stays inside a run's lease.
 */
export const PAGE_FIRST_TOKENS = 6000;
/** A later run's pages: a few, read at length. */
export const LATER_CHARS = { page: 6000, total: 30_000 } as const;
/**
 * The first run's pages: breadth over depth. Every page gets an equal cut of `total` (about 22,000 tokens of input),
 * never more than `page` nor less than `least`, so 15 pages are read 6,000 characters each and 40 pages 2,250 each.
 */
export const FIRST_CHARS = { page: 6000, least: 1500, total: 90_000 } as const;

/** `stage`: a deal of the space moved in Fennec, heard by the deal-stage moment (H12), whose own switch is its trigger's. */
export type PageCause = "call" | "sent" | "daily" | "asked" | "stage";

export interface PageDeps extends IdentityDeps, ModelDeps, FactsDeps {
  env?: Env;
  now?: Date;
}

export type PageOutcome =
  | {
      status: "kept";
      runId: string;
      /** The page, once it is one; null while it waits as a proposed page. */
      pageId: string | null;
      version: number | null;
      /** The proposal it filed on the page (sections 2 to 5, or all of it where AI only suggests), if it filed one. */
      proposalId: string | null;
      pageProposalId: string | null;
      /** Whether the model's sections were written: `stopped` names why not in `reason`. */
      ai: "written" | "none" | "stopped";
      reason: string | null;
      /** Sections whose heading a person renamed or removed, left as they are. */
      missing: Array<Section | "delivery">;
      /** Why the page was left as it is: a person editing the very lines, or a person declined the proposed page. */
      kept: "person-edited" | "declined" | null;
    }
  | { status: "skipped"; why: OffReason | "identity" | "unreadable" | "not-asked" | "no-right" | "busy" | "ran"; words: string };

type Identity = Extract<Awaited<ReturnType<typeof brainIdentity>>, { ok: true }>;

const NOTE = "Where things stand, kept by the brain.";
const PROPOSAL_NOTE = "What newer sources add to this page or correct in it, for a person to accept.";
/** Said in the proposal where the page is not marked and the brain may not mark it. */
export const UNMARKED_NOTE = "This page is not marked internal, so a room could take it: someone who edits this space can mark it internal in its page info.";

/** Said to the model: Library's own words, never a page's. */
const FIRST_INSTRUCTIONS = [
  "You keep a one-page overview of where things stand with one outside party (them), for the people of the organisation that works with them (us).",
  "You are given the pages of their space and Library's facts. The fact of kind us names our organisation, and each fact of kind ours names one of our own people who appears in the pages: they are us, never them.",
  "Each page has a fact of kind source that says what the page is. call-record: the notes of a call, a record of what was actually said. sent: the version of a document that was sent to them. outside: a document or message that came from outside our organisation, usually theirs. our-plan: our own preparation (a plan, a script, a call sheet, questions we mean to ask), which says what we intend and never what happened. file or page: Library does not know; judge from the text who wrote it, and whether it records what happened or what someone intends.",
  "Using only what the pages state, write these lists.",
  "stands: two or three sentences on the stage, what they want, and what happens next and when. What only our own plan says is an intention: say it as one, or leave it out.",
  "people: their people only: who decides, who champions and anyone else who matters. name is the person's name as a page writes it, once, and nothing else. title is their job title, company the organisation they belong to, email their address where a page gives one (each empty where no page says). role is decides, champions or other. text is a short note on why they matter, without repeating their name, title or company. Never list one of our own people, whatever part they play.",
  "asked: what they asked for or required of us, each quoted exactly as a page writes their words (text is the quote), only from a call record or a document of theirs. A question we plan to ask them is not something they asked for.",
  "proposed: the scope we proposed and the amount quoted for it, only from a sent version or a call record, so only what was actually sent or said to them. A figure or a line in our own plan or script was not proposed.",
  "open: open questions and risks.",
  "For every item, pages lists the ids of the pages that state it, at most three: each page's id is in its tag. Never state anything the pages do not; leave an item out, or a list empty, rather than guess. Write plain sentences, with commas and never dashes as punctuation. Leave replaces empty.",
].join("\n");

const LATER_INSTRUCTIONS = [
  FIRST_INSTRUCTIONS.replace(" Leave replaces empty.", ""),
  "The first page given is the overview as it stands now, and is never a source: cite the other pages. A number in brackets at the end of one of its lines is that line's source, not part of what it says.",
  "Write stands afresh. For people, asked, proposed and open, list only what the other pages add to the overview or correct in it, never what it says already; where an item corrects a line of the overview, put that line's text, exactly as written, in replaces, else leave replaces empty.",
].join("\n");

/** A middle section with nothing it may rest on: said in the page's "Not written yet" words, never guessed. */
const NOT_ANSWERED = NOT_YET("the model did not answer; the next refresh asks again.");
const NO_ASK_SOURCE = NOT_YET("no call record or document of theirs has been read, so nothing says what they asked for.");
const NO_PROPOSAL_SOURCE = NOT_YET("no call record or sent version says what was proposed. Record a version as sent in its History, and the next refresh reads it.");

const keyed = async (db: DbOrTx, spaceId: string) =>
  (await db.select({ id: pages.id, title: pages.title, audience: pages.audience }).from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, OVERVIEW_KEY), isNull(pages.trashedAt), isNull(pages.templateScope))))[0] ?? null;

/** Whether the space is one the page is kept in: a shared space whose type is for one outside party. */
async function asksForPage(db: DbOrTx, spaceId: string): Promise<boolean> {
  const [row] = await db
    .select({ kind: spaces.kind, forOneParty: spaceTypes.forOneParty })
    .from(spaces)
    .innerJoin(spaceTypes, and(eq(spaceTypes.organisationId, spaces.organisationId), eq(spaceTypes.id, spaces.typeId)))
    .where(eq(spaces.id, spaceId));
  return row?.kind === "shared" && row.forOneParty === true;
}

const lastRun = async (db: DbOrTx, organisationId: string, spaceId: string, opts: { except?: string; done?: boolean } = {}) =>
  (
    await db
      .select({ id: brainRuns.id, at: brainRuns.startedAt })
      .from(brainRuns)
      .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "page"), eq(brainRuns.spaceId, spaceId), opts.except ? ne(brainRuns.id, opts.except) : undefined, opts.done ? eq(brainRuns.status, "done") : undefined))
      .orderBy(desc(brainRuns.startedAt))
      .limit(1)
  )[0] ?? null;

export type Queued = { queued: true; runAt: Date } | { queued: false; why: OffReason | "option-off" | "not-asked" | "ceiling"; words: string; retryAt?: Date };

const OPTION_OF = { call: "onCall", sent: "onSent", daily: "daily" } as const;

/**
 * Queues the space's next run: at once, or at the end of the floor after its last run, so every trigger inside one
 * floor is one run (one job per space and window, by its key). A space with a run already waiting gets no second one
 * (a person's ask while its run is under way gets one more, after it, since that run read the space before they asked),
 * and an organisation that started `PAGE_ORG_HOURLY` runs in the last hour (or has that many waiting) gets none more
 * until it has room: a trigger turned away then is not lost, since the sweep finds what it was about (a filed call, a
 * send, a change) on a later round. Answers when it will run, or why it will not.
 */
export async function queuePage(db: DbOrTx, organisationId: string, spaceId: string, cause: PageCause, opts: { now?: Date; env?: Env } = {}): Promise<Queued> {
  const off = await whyOff(db, organisationId, "page", spaceId, opts.env ?? env());
  if (off) return { queued: false, why: off, words: OFF_WORDS[off] };
  if (cause !== "asked" && cause !== "stage" && !pageOptions((await orgSwitch(db, organisationId, "page")).options)[OPTION_OF[cause]]) {
    return { queued: false, why: "option-off", words: "A manager switched this trigger off for overview pages, on Settings, Brain." };
  }
  if (!(await asksForPage(db, spaceId))) return { queued: false, why: "not-asked", words: "Overview pages are kept in a space whose type is for one outside party (Settings, Space types)." };
  const now = opts.now ?? new Date();
  // One waiting run per space: a filing of hundreds of calls (a load of past calls) is one run, not hundreds.
  const jobs = await db
    .select({ id: jobOutbox.id, runAt: jobOutbox.runAt, status: jobOutbox.status, payload: jobOutbox.payload })
    .from(jobOutbox)
    .where(and(eq(jobOutbox.kind, PAGE_JOB), inArray(jobOutbox.status, ["pending", "running"]), sql`${jobOutbox.payload} ->> 'spaceId' = ${spaceId}`))
    .limit(5);
  const waiting = jobs.find((j) => j.status === "pending");
  if (waiting) {
    // A person's ask rides on the waiting run, which then runs as theirs (a declined proposed page is proposed again).
    if (cause === "asked" && waiting.payload.cause !== "asked") {
      await db.update(jobOutbox).set({ payload: { ...waiting.payload, cause: "asked" } }).where(and(eq(jobOutbox.id, waiting.id), eq(jobOutbox.status, "pending")));
    }
    return { queued: true, runAt: waiting.runAt };
  }
  // A run under way read the space before this trigger. A person's Refresh gets one run after it; any other trigger is
  // found by the sweep, which looks for a call, a send or a change since that run began.
  const running = jobs.filter((j) => j.status === "running");
  if (running.length && cause !== "asked") return { queued: true, runAt: running[0]!.runAt };
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
  const [busy] = (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM brain_runs WHERE organisation_id = ${organisationId} AND capability = 'page' AND started_at > ${hourAgo}::timestamptz)
         + (SELECT count(*)::int FROM job_outbox WHERE kind = ${PAGE_JOB} AND status IN ('pending', 'running') AND payload ->> 'organisationId' = ${organisationId}) AS n,
           (SELECT min(started_at) FROM brain_runs WHERE organisation_id = ${organisationId} AND capability = 'page' AND started_at > ${hourAgo}::timestamptz) AS oldest`)) as unknown as Array<{ n: number; oldest: string | Date | null }>;
  if ((busy?.n ?? 0) >= PAGE_ORG_HOURLY) {
    // Room again once the hour's oldest run is an hour old (or, with only waiting runs, after the floor).
    const retryAt = busy?.oldest ? new Date(new Date(busy.oldest).getTime() + 3_600_000) : new Date(now.getTime() + PAGE_FLOOR_MS);
    return { queued: false, why: "ceiling", retryAt, words: `The brain keeps at most ${PAGE_ORG_HOURLY} overview pages an hour in this organisation, and has that many in hand. Ask again after ${retryAt.toISOString()}; meanwhile a later sweep comes to this one.` };
  }
  const last = await lastRun(db, organisationId, spaceId);
  // After the floor of the last run and of each running job, so a follow-up never shares a running job's window (its key).
  const runAt = new Date(Math.max(now.getTime(), last ? last.at.getTime() + PAGE_FLOOR_MS : 0, ...running.map((j) => j.runAt.getTime() + PAGE_FLOOR_MS)));
  const window = Math.floor(runAt.getTime() / PAGE_FLOOR_MS);
  await enqueueDelivery(db, PAGE_JOB, { organisationId, spaceId, slot: `${spaceId}:${window}`, cause }, { idempotencyKey: `${PAGE_JOB}:${spaceId}:${window}`, runAt });
  return { queued: true, runAt };
}

export type Asked = { queued: true; runAt: Date; page: { id: string; title: string } | null } | { queued: false; why: string; words: string; retryAt?: Date };

/** Someone who edits the space asks for its page to be refreshed: queued, answered at once (the run is the worker's). */
export async function askForPage(db: Db, viewer: Viewer, spaceId: string, opts: { now?: Date; env?: Env } = {}): Promise<Asked> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) return { queued: false, why: "not-found", words: "There is no space by that id that you can open." };
  if (!forOneParty(space) || space.kind !== "shared") return { queued: false, why: "not-asked", words: "Overview pages are kept in a space whose type is for one outside party (Settings, Space types)." };
  if (!canEditPages(space)) return { queued: false, why: "forbidden", words: "Only the people who may edit this space ask for its overview to be refreshed, since the brain writes there." };
  const q = await queuePage(db, viewer.organisationId, space.id, "asked", opts);
  if (!q.queued) return q;
  return { ...q, page: (await overviewPages(db, viewer.organisationId, [space.id])).get(space.id) ?? null };
}

/** Whether one of the space's keyed pages had a version sent after `since` (ever, with none): a room's add or publish, a pinned share, a send recorded. The only sends the page says anything of (./assemble.ts). */
async function sentSince(db: DbOrTx, org: string, spaceId: string, since: Date | null): Promise<boolean> {
  const inSpace = and(eq(pages.organisationId, org), eq(pages.spaceId, spaceId), isNull(pages.trashedAt), isNotNull(pages.key))!;
  const after = since ?? new Date(0);
  const [room] = await db
    .select({ id: roomPublications.id })
    .from(roomPublications)
    .innerJoin(roomItems, and(eq(roomItems.organisationId, roomPublications.organisationId), eq(roomItems.id, roomPublications.itemId)))
    .innerJoin(pages, and(eq(pages.organisationId, roomItems.organisationId), eq(pages.id, roomItems.pageId)))
    .where(and(inSpace, inArray(roomPublications.action, ["added", "published"]), gt(roomPublications.publishedAt, after)))
    .limit(1);
  if (room) return true;
  const [share] = await db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .where(and(inSpace, inArray(shares.kind, ["email", "link"]), eq(shares.followsLatest, false), gt(shares.createdAt, after)))
    .limit(1);
  if (share) return true;
  const [out] = await db
    .select({ id: outsideSends.id })
    .from(outsideSends)
    .innerJoin(pages, and(eq(pages.organisationId, outsideSends.organisationId), eq(pages.id, outsideSends.pageId)))
    .where(and(inSpace, isNull(outsideSends.withdrawnAt), gt(outsideSends.recordedAt, after)))
    .limit(1);
  return !!out;
}

/**
 * Whether any page of the space but the overview changed after `since` (ever, with none), by anyone but the brain in
 * its own runs (a `brn_` session): a briefing, a gardener's fix or a call page is not a reason for a daily run (a call
 * is its own, `callSince`).
 */
async function changedSince(db: DbOrTx, org: string, spaceId: string, since: Date | null): Promise<boolean> {
  const [hit] = await db
    .select({ id: versions.id })
    .from(versions)
    .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
    .where(
      and(
        eq(pages.organisationId, org),
        eq(pages.spaceId, spaceId),
        isNull(pages.trashedAt),
        isNull(pages.templateScope),
        sql`${pages.key} IS DISTINCT FROM ${OVERVIEW_KEY}`,
        gt(versions.createdAt, since ?? new Date(0)),
        sql`(${versions.mcpSessionId} IS NULL OR ${versions.mcpSessionId} NOT LIKE 'brn\_%')`,
      ),
    )
    .limit(1);
  return !!hit;
}

/** Whether the deal-stage moment heard one of the space's deals move after `since` (H12): the sweep's catch for a move's own trigger turned away at the ceiling. */
async function movedSince(db: DbOrTx, org: string, space: Parameters<typeof movesOf>[1], since: Date | null, on: Date | null): Promise<boolean> {
  if (!on) return false;
  const moves = movesOf(org, space, on);
  if (!moves) return false;
  const [hit] = await db.select({ at: brainDealMoves.updatedAt }).from(brainDealMoves).where(and(moves, gt(brainDealMoves.updatedAt, since ?? new Date(0)))).limit(1);
  return !!hit;
}

/** Whether a call was filed in the space after `since`: the sweep's catch for a filing's own trigger turned away at the ceiling. */
async function callSince(db: DbOrTx, org: string, spaceId: string, since: Date | null): Promise<boolean> {
  const [hit] = await db
    .select({ at: brainCallPages.updatedAt })
    .from(brainCallPages)
    .where(and(eq(brainCallPages.organisationId, org), eq(brainCallPages.spaceId, spaceId), gt(brainCallPages.updatedAt, since ?? new Date(0))))
    .limit(1);
  return !!hit;
}

/**
 * When this process's sweep last looked at each space. Kept in memory: a restart starts the rotation again, from a
 * random place (`ROTATION_START`). Never a reason to run, only the order the sweep looks in.
 */
const lookedAt = new Map<string, number>();

/**
 * Where this process's rotation starts among the spaces it has not looked at yet, as a fraction of them. Random, so a
 * restart (which forgets what was looked at) does not begin with the same spaces each time: with more spaces that can
 * never run than one sweep looks at, restarts more often than a full round would otherwise keep the rest waiting.
 */
const ROTATION_START = Math.random();

/**
 * The spaces one sweep looks at, at most `limit`: those it has not looked at yet first (from `start` among them, in
 * their order by when each was last kept), then those it looked at longest ago. Every space comes round within a few
 * sweeps, however many of them can never run (switched off there, a type that lets AI only read, nothing to keep);
 * ordered by the last run alone, those would stay first for ever.
 */
export function sweepOrder<T extends { id: string }>(spaces: T[], lastOf: ReadonlyMap<string, Date>, limit = PAGE_SWEEP_SCAN, looked: ReadonlyMap<string, number> = lookedAt, start = ROTATION_START): T[] {
  const sorted = [...spaces].sort(
    (a, b) => (looked.get(a.id) ?? 0) - (looked.get(b.id) ?? 0) || (lastOf.get(a.id)?.getTime() ?? 0) - (lastOf.get(b.id)?.getTime() ?? 0) || a.id.localeCompare(b.id),
  );
  const fresh = sorted.filter((sp) => !looked.has(sp.id));
  const at = Math.floor(start * fresh.length);
  return [...fresh.slice(at), ...fresh.slice(0, at), ...sorted.filter((sp) => looked.has(sp.id))].slice(0, limit);
}

/**
 * The lane's check, every fifteen minutes: in each organisation where overview pages run, each space the brain may
 * file in whose type is for one outside party gets a run queued when a call was filed or one of its keyed versions was
 * sent since the last run, or one of its deals moved in Fennec (while the deal-stage moment is on there and the stage is
 * shown, H12), or, a day after the last, when a person (or another agent) changed anything in it. Bounded:
 * it looks at `PAGE_SWEEP_SCAN` spaces per organisation, those it looked at longest ago first (`sweepOrder`), and
 * queues at most `PAGE_SWEEP_MAX`, under `queuePage`'s hourly ceiling. An upgraded install queues nothing until an
 * admin switches the part on.
 */
export async function sweepPages(db: Db, deps: PageDeps & { organisationIds?: string[]; rotationStart?: number } = {}): Promise<number> {
  const now = deps.now ?? new Date();
  const e = deps.env ?? env();
  const orgs =
    deps.organisationIds ??
    (
      await db
        .selectDistinct({ id: organisations.id })
        .from(organisations)
        .innerJoin(spaceTypes, and(eq(spaceTypes.organisationId, organisations.id), eq(spaceTypes.forOneParty, true)))
    ).map((o) => o.id);
  let queued = 0;
  for (const organisationId of orgs) {
    if (await whyOff(db, organisationId, "page", null, e)) continue;
    const options = pageOptions((await orgSwitch(db, organisationId, "page")).options);
    // The deal-stage moment's trigger is its own switch (H12), and it shows nothing while the stage is not shown.
    const heard = options.showStage && !!(await momentOnSince(db, organisationId, "fennec-stage", null));
    if (!options.onCall && !options.onSent && !options.daily && !heard) continue;
    const identity = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
    if (!identity.ok) continue;
    // Each space's last run, in one read; those kept longest ago (or never) are looked at first.
    const lastOf = new Map(
      (
        await db
          .select({ spaceId: brainRuns.spaceId, at: sql<Date>`max(${brainRuns.startedAt})`.mapWith(brainRuns.startedAt) })
          .from(brainRuns)
          .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "page"), isNotNull(brainRuns.spaceId)))
          .groupBy(brainRuns.spaceId)
      ).map((r) => [r.spaceId!, r.at] as const),
    );
    const candidates = sweepOrder((await listSpaces(db, identity.viewer)).filter((sp) => sp.kind === "shared" && forOneParty(sp)), lastOf, PAGE_SWEEP_SCAN, lookedAt, deps.rotationStart);
    const at = Date.now();
    let here = 0;
    for (const space of candidates) {
      if (here >= PAGE_SWEEP_MAX) break;
      // Looked at once examined: a space the sweep stopped before keeps its place at the front of the next one.
      lookedAt.set(space.id, at);
      if (await whyOff(db, organisationId, "page", space.id, e)) continue;
      const how = await brainFiling(db, identity.viewer, space.id);
      if (how !== "version" && how !== "proposal") continue;
      const last = lastOf.get(space.id) ?? null;
      const cause: PageCause | null =
        options.onCall && (await callSince(db, organisationId, space.id, last))
          ? "call"
          : options.onSent && (await sentSince(db, organisationId, space.id, last))
            ? "sent"
            : heard && (await movedSince(db, organisationId, space, last, await momentOnSince(db, organisationId, "fennec-stage", space.id)))
              ? "stage"
              : options.daily && (!last || now.getTime() - last.getTime() >= PAGE_DAILY_MS) && (await changedSince(db, organisationId, space.id, last))
                ? "daily"
                : null;
      if (!cause) continue;
      if ((await queuePage(db, organisationId, space.id, cause, { now, env: e })).queued) {
        here++;
        queued++;
      }
    }
  }
  return queued;
}

/** The organisation's overview template, where every reader of the page could read it; null for the starter's sections. */
async function templateText(db: DbOrTx, identity: Viewer, spaceId: string): Promise<string | null> {
  const rows = await db
    .select({ id: pages.id, confidential: pages.confidential })
    .from(pages)
    .where(and(eq(pages.organisationId, identity.organisationId), eq(pages.key, OVERVIEW_KEY), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)))
    .orderBy(asc(pages.createdAt), asc(pages.id))
    .limit(5);
  for (const r of rows) {
    const page = await getPage(db, identity, r.id);
    if (!page || r.confidential === true || !everyReaderReads(page.space, spaceId)) continue;
    const d = await deliverable(db, { organisationId: identity.organisationId, pageId: r.id }, "latest");
    if (d.ok && d.version.markdown) return d.version.markdown;
  }
  return null;
}

/**
 * Who first wrote each line of the page, for what the brain rewrites: the brain's agent only where the first version
 * that holds the line was the brain's: written by the agent alone, or the brain's own proposal accepted as it was
 * (lib/brain/whose.ts, the one rule). Any other version with a person among its authors (the brain's text edited in a live
 * session, a cut of a session, a proposal a person accepted with their own edit) makes its new lines a person's, never
 * the brain's to remove. Purges keep the broader rule (scrub.ts: the agent among the authors), since what they take is
 * the brain's copy of a call, wherever it went.
 */
function authorship(all: Array<{ number: number; markdown: string | null; authorIds: string[] }>, brain: Brain, from: FromProposals): Map<string, "brain" | "person"> {
  const first = new Map<string, "brain" | "person">();
  for (const v of all) {
    const brainAlone = brainsOwn(v, from, brain);
    for (const raw of (v.markdown ?? "").split("\n")) {
      const body = lineBody(raw);
      if (body && !first.has(body)) first.set(body, brainAlone ? "brain" : "person");
    }
  }
  return first;
}

/** What a person turned down in the brain's earlier proposals on the page: never proposed again. */
async function declined(db: DbOrTx, pageId: string, agentId: string): Promise<Set<string>> {
  const rows = await db
    .select({ markdown: proposalChanges.proposedMarkdown })
    .from(proposalChanges)
    .innerJoin(proposals, eq(proposals.id, proposalChanges.proposalId))
    .where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, agentId), eq(proposalChanges.decision, "rejected"), isNotNull(proposalChanges.proposedMarkdown)));
  return new Set(rows.flatMap((r) => (r.markdown ?? "").split("\n").filter((l) => lineBody(l)).map(claimOf)));
}

/** The facts the model is sent, as typed records lib/brain/context.ts writes and quotes; the stage only where it is shown. */
function factsOf(f: OverviewFacts, us: Us): PayloadFact[] {
  return [
    { kind: "today", at: f.madeAt },
    { kind: "us", organisation: us.names[0] ?? "", people: us.people.map((p) => p.name) },
    ...f.sources.map((s): PayloadFact => ({ kind: "source", pageId: s.pageId, is: s.is })),
    ...(f.stage ? [{ kind: "stage" as const, deal: f.stage.deal.title, stage: f.stage.stage, status: f.stage.status }] : []),
    ...f.timeline.map((t): PayloadFact => (t.what === "call" ? { kind: "call", at: t.at, pageId: t.cite.pageId, version: t.cite.version } : { kind: "sent", at: t.at, how: t.how ?? "outside", pageId: t.cite.pageId, version: t.cite.version })),
  ];
}

/** Who "we" are: the organisation's name (Foxden Admin's where it is connected, else Library's own), its email domain and its people. */
async function whoWeAre(db: DbOrTx, organisationId: string): Promise<Us> {
  const [org] = await db.select({ name: organisations.name, domain: organisations.domain }).from(organisations).where(eq(organisations.id, organisationId));
  const people = await db.select({ name: users.name, email: users.email }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt))).limit(500);
  const names = [...new Set([workspaceName(org?.name ?? ""), org?.name ?? ""].map((n) => n.trim()).filter(Boolean))];
  return { names, domain: org?.domain?.includes(".") ? org.domain : null, people };
}

/** Each claim's citations whose version can still be read (a call forgotten since it was read is cited no more); a claim left with none goes. */
async function stillCited<T extends Claim>(db: DbOrTx, org: string, claims: T[], read: Map<string, PayloadPage>): Promise<T[]> {
  const ok = new Map<string, boolean>();
  const check = async (pageId: string) => {
    if (!ok.has(pageId)) {
      const r = read.get(pageId);
      ok.set(pageId, !!r && (await deliverable(db, { organisationId: org, pageId }, { versionId: r.versionId })).ok);
    }
    return ok.get(pageId)!;
  };
  const out: T[] = [];
  for (const c of claims) {
    const cites = [];
    for (const x of c.cites) if (await check(x.pageId)) cites.push(x);
    if (cites.length) out.push({ ...c, cites });
  }
  return out;
}

/** Each person named linked to the page that answers to the name, where one does and every reader of the page reads it (H18's rule). */
async function linkPeople(db: Db, identity: Viewer, at: { spaceId: string; pageId: string | null; title: string }, people: AiSections["people"]): Promise<AiSections["people"]> {
  if (!people.length) return people;
  const targets = (await mentionTargets(db, identity, { text: people.map((p) => p.name).join("\n"), spaceId: at.spaceId, pageId: at.pageId, title: at.title })) ?? [];
  const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return people.map((p) => {
    const t = targets.find((x) => x.names.some((n) => fold(n) === fold(p.name)));
    return { ...p, link: t ? linkFor(t, p.name) : null };
  });
}

type Written = { pageId: string | null; version: number | null; proposalId: string | null; pageProposalId: string | null; kept: "person-edited" | "declined" | null; refused: string | null };

/**
 * Withdraws the brain's other open proposals on the page once a newer one is filed (it is what the sources say now),
 * dropping their text, so a superseded proposal never keeps a line a forgotten call would have to be found in.
 */
async function withdrawOwn(db: Db, identity: Identity, organisationId: string, pageId: string, keep: string): Promise<void> {
  const open = await db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, identity.userId), eq(proposals.status, "open"), ne(proposals.id, keep)));
  for (const p of open) await withdrawProposal({ actor: identity.actor, organisationId, proposalId: p.id, dropText: true }, db);
}

export async function keepPage(db: Db, input: { organisationId: string; spaceId: string; slot: string; cause?: PageCause }, deps: PageDeps = {}): Promise<PageOutcome> {
  const e = deps.env ?? env();
  const now = deps.now ?? new Date();
  const { organisationId, spaceId } = input;
  const off = await whyOff(db, organisationId, "page", spaceId, e);
  if (off) return { status: "skipped", why: off, words: OFF_WORDS[off] };
  const identity = await brainIdentity(db, organisationId, { env: e, decide: deps.decide });
  if (!identity.ok) return { status: "skipped", why: "identity", words: identity.words };
  const space = await getSpace(db, identity.viewer, { id: spaceId });
  if (!space) return { status: "skipped", why: "unreadable", words: "The brain's agent cannot open this space: a manager adds it as a member, or opens the space to the organisation." };
  if (space.kind !== "shared" || !forOneParty(space)) return { status: "skipped", why: "not-asked", words: "Overview pages are kept in a space whose type is for one outside party (Settings, Space types)." };
  const how = await brainFiling(db, identity.viewer, spaceId);
  if (how !== "version" && how !== "proposal") {
    const w = brainFilingWords(how, space.name);
    return { status: "skipped", why: "no-right", words: `${w.why} ${w.fix}` };
  }

  // One run per space at a time: a second waits for the floor after it.
  const switchRow = await orgSwitch(db, organisationId, "page");
  const since = (await lastRun(db, organisationId, spaceId, { done: true }))?.at ?? null;
  const begun = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`brain-page:${spaceId}`}))`);
    const [busy] = await tx
      .select({ id: brainRuns.id })
      .from(brainRuns)
      .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "page"), eq(brainRuns.spaceId, spaceId), eq(brainRuns.status, "running"), gt(brainRuns.startedAt, new Date(now.getTime() - RUN_LEASE_MS)), ne(brainRuns.slot, input.slot)))
      .limit(1);
    if (busy) return "busy" as const;
    return beginRun(tx, { organisationId, capability: "page", slot: input.slot, actorId: identity.userId, spaceId, cap: switchRow.cap });
  });
  if (begun === "busy") {
    await queuePage(db, organisationId, spaceId, "asked", { now, env: e });
    return { status: "skipped", why: "busy", words: "The brain is keeping this page now; this asks again after it." };
  }
  if (!begun) return { status: "skipped", why: "ran", words: "This page was just kept." };
  const run = begun;

  try {
    const written = await keepIn(db, run, identity, space, how, { since, now, env: e, deps, cause: input.cause ?? "asked", options: pageOptions(switchRow.options) });
    // A write the path refused is said and stops the run, never fails it: a failed run is taken over and asked again.
    const reason = written.refused ? `refused-${written.refused}`.replace(/[^a-z0-9-]/g, "-").slice(0, 80) : (written.reason ?? written.kept);
    await finishRun(db, run, written.ai === "stopped" || written.refused ? "stopped" : "done", reason);
    return { status: "kept", runId: run.id, pageId: written.pageId, version: written.version, proposalId: written.proposalId, pageProposalId: written.pageProposalId, ai: written.ai, reason, missing: written.missing, kept: written.kept };
  } catch (err) {
    if (err instanceof RunStopped) {
      await finishRun(db, run, "stopped", err.reason);
      return { status: "kept", runId: run.id, pageId: null, version: null, proposalId: null, pageProposalId: null, ai: "stopped", reason: err.reason, missing: [], kept: null };
    }
    await finishRun(db, run, "failed", "error");
    throw err;
  }
}

async function keepIn(
  db: Db,
  run: Run,
  identity: Identity,
  space: { id: string; slug: string; name: string; fennecCompanyId: string | null },
  how: "version" | "proposal",
  o: { since: Date | null; now: Date; env: Env; deps: PageDeps; cause: PageCause; options: ReturnType<typeof pageOptions> },
): Promise<Written & { ai: "written" | "none" | "stopped"; reason: string | null; missing: Array<Section | "delivery"> }> {
  const { organisationId } = run;
  // The deal-stage moment on here (H12): the deals it heard move are the page's too, and won ones start Delivery.
  const heard = await momentOnSince(db, organisationId, "fennec-stage", space.id);
  const { timeZone } = await organisationDefaults(db, organisationId);
  const day = formatDate(o.now, { timeZone });
  const page = await keyed(db, space.id);
  const all = page ? await db.select({ number: versions.number, markdown: versions.markdown, authorIds: versions.authorIds }).from(versions).where(eq(versions.pageId, page.id)).orderBy(asc(versions.number)) : [];
  const latest = all.at(-1) ?? null;
  const brainFirst = all.find((v) => v.authorIds.includes(identity.userId)) ?? null;
  const first = !brainFirst;
  const template = readTemplate(await templateText(db, identity.viewer, space.id));
  // Only the agent named now: an earlier agent's lines count as a person's from the day another was named.
  const brain: Brain = { actorId: identity.userId, ids: new Set() };
  const by = authorship(all, brain, page ? await fromBrainProposals(db, page.id, brain) : { asProposed: new Set(), edited: new Map() });
  // A template's line is a placeholder the brain replaces; any line no version written by the brain alone holds first is a person's.
  const owner: Owner = (raw) => (template.lines.has(lineBody(raw)) || by.get(lineBody(raw)) === "brain" ? "brain" : "person");
  const mine = (latest?.markdown ?? "").split("\n").filter((l) => l.trim() && owner(l) === "brain").map(lineBody);
  const headings = brainFirst?.markdown ? parsePage(brainFirst.markdown).sections.map((s) => s.heading).slice(0, SECTIONS.length) : null;
  const pageHeadings = headings && headings.length === SECTIONS.length ? headings : template.headings;
  // Written again once, as the first time (read broadly, the brain's own lines of every section rewritten, a person's
  // left alone): a page in the form earlier (one of the brain's lines still cites by a whole title), and a
  // page whose first write the model did not answer. Only by lines in the five sections this run can rewrite, so
  // once the model answers none is left, and a section a person renamed never keeps every later run a first one.
  const five = new Set(pageHeadings.slice(0, 5));
  const inFive = latest?.markdown ? parsePage(latest.markdown).sections.filter((x) => five.has(x.heading)).flatMap((x) => x.lines.filter((l) => l.trim() && owner(l) === "brain").map(lineBody)) : [];
  const again = !first && inFive.some((l) => isLegacyLine(l) || l === NOT_ANSWERED);
  const fresh = first || again;
  // The deals the brain's own won lines name now: checked with Fennec again on every run, the moment on or not (H12 review 2).
  const shown = [...new Set(mine.flatMap((l) => [wonDeal(l)].filter((x): x is string => !!x)))];
  const facts = (await assembleOverview(db, identity.viewer, space.id, { since: o.since, now: o.now, readDeal: o.deps.readDeal, showStage: o.options.showStage, heard, shown, broad: fresh }))!;
  const title = page?.title ?? `${space.name} overview`;
  const us = await whoWeAre(db, organisationId);

  // The model, for sections 1 to 5, from the sources and (after the first time) the page as it stands.
  const model = brainModel(db, run, { env: o.env, fetchImpl: o.deps.fetchImpl });
  let ai: AiSections | null = null;
  let stopped: string | null = null;
  // What the model was asked and what came of it, for the run's log: null where it was not asked.
  let asked: { set: string; dropped: Dropped; kept: number } | null = null;
  let readIs = new Set<string>();
  const pins = new Map(facts.sources.filter((s) => s.sent).map((s) => [s.pageId, s.versionId] as const));
  const ids = [...(page && !fresh ? [page.id] : []), ...facts.sources.map((s) => s.pageId)];
  // A deal's move needs no AI (the stage and Delivery are facts): a `stage` run on a page already written asks the model
  // only where a call was filed, a version sent or a page changed since the last run (H12 review 6).
  const quiet =
    o.cause === "stage" &&
    !fresh &&
    !!o.since &&
    !(await callSince(db, organisationId, space.id, o.since)) &&
    !(await sentSince(db, organisationId, space.id, o.since)) &&
    !(await changedSince(db, organisationId, space.id, o.since));
  if (facts.sources.length && !quiet) {
    // A run taken over after an attempt that failed past its model call is not asked again for what it already read.
    const [prior] = await db.select({ aiCalls: brainRuns.aiCalls, read: brainRuns.readVersionIds }).from(brainRuns).where(eq(brainRuns.id, run.id));
    const { payload, read } = await buildPayload(db, run, identity.viewer, {
      tier: "best",
      instructions: fresh ? FIRST_INSTRUCTIONS : LATER_INSTRUCTIONS,
      pageIds: ids,
      pins,
      facts: factsOf(facts, us),
      timeZone,
      maxTokens: fresh ? PAGE_FIRST_TOKENS : PAGE_MAX_TOKENS,
      // The first time, breadth over depth: an equal cut of every page.
      pageChars: fresh ? Math.max(FIRST_CHARS.least, Math.min(FIRST_CHARS.page, Math.floor(FIRST_CHARS.total / ids.length))) : LATER_CHARS.page,
      totalChars: fresh ? FIRST_CHARS.total : LATER_CHARS.total,
    });
    const askedBefore = (prior?.aiCalls ?? 0) > 0 && payload.versionIds.every((v) => prior!.read.includes(v));
    if (askedBefore) stopped = "asked-before";
    else if (read.some((r) => r.pageId !== page?.id)) {
      const isOf = new Map(facts.sources.map((s) => [s.pageId, s.is] as const));
      const readable = read.map((r) => ({ ...r, is: isOf.get(r.pageId) }));
      readIs = new Set(readable.flatMap((r) => (r.pageId !== page?.id && r.is ? [r.is] : [])));
      asked = { set: contentHash([...payload.versionIds].sort().join("\n")), dropped: {}, kept: 0 };
      try {
        // Later runs pull cited facts out of a few pages into a fixed shape: little to weigh, so low effort. The first
        // time there are many pages, and whose words each holds to weigh: medium.
        const answer = await model.complete(payload, { schema: OVERVIEW_SCHEMA, effort: fresh ? "medium" : "low" });
        const got = readAnswer(answer, readable, page?.id ?? null, us);
        if (!got) stopped = "wrong-shape";
        else {
          const { dropped, ...sections } = got;
          ai = sections;
          asked.dropped = dropped;
        }
      } catch (err) {
        // At the cap nothing more can be written; any other failure leaves the facts to write.
        if (!(err instanceof RunStopped) || err.reason === "cap") throw err;
        stopped = err.reason;
      }
      if (ai) {
        const byId = new Map(read.map((r) => [r.pageId, r]));
        ai = {
          stands: await stillCited(db, organisationId, ai.stands, byId),
          people: await linkPeople(db, identity.viewer, { spaceId: space.id, pageId: page?.id ?? null, title }, await stillCited(db, organisationId, ai.people, byId)),
          asked: await stillCited(db, organisationId, ai.asked, byId),
          proposed: await stillCited(db, organisationId, ai.proposed, byId),
          open: await stillCited(db, organisationId, ai.open, byId),
        };
        asked.kept = ai.stands.length + ai.people.length + ai.asked.length + ai.proposed.length + ai.open.length;
      }
    }
  }

  // Each source's number on this page: the one the page gives it already, else the next, in the order of Sources. A
  // page read only because the first run reads broadly takes a number once a line cites it.
  const had = numbersOn(latest?.markdown ?? "");
  const numberOf = new Map<string, number>();
  for (const [n, at] of had) if (!numberOf.has(at.pageId)) numberOf.set(at.pageId, n);
  let next = Math.max(0, ...had.keys()) + 1;
  const number = (c: { pageId: string }) => {
    if (!numberOf.has(c.pageId)) numberOf.set(c.pageId, next++);
    return numberOf.get(c.pageId)!;
  };
  const citedNow = new Set(ai ? [...ai.stands, ...ai.people, ...ai.asked, ...ai.proposed, ...ai.open].flatMap((c) => c.cites.map((x) => x.pageId)) : []);
  for (const s of facts.sourceLines) if (s.recent || citedNow.has(s.cite.pageId)) number(s.cite);
  const w = lineWords(day, { number, roles: template.roles });

  const lines: SectionLines = {};
  const proposals: SectionProposals = {};
  // The deal: its stage where an admin chose to show it, else only the reference to it in Fennec. While Fennec does not
  // answer (H12 review 5), the brain's deal line stays as the page has it, never swapped for the bare link and back.
  const freshDeal = facts.stage ? [w.stage(facts.stage)] : facts.dealId ? [w.deal(facts.dealId)] : [];
  const outage = facts.stageWhy === "unreachable" || facts.stageWhy === "refused" || facts.stageWhy === "unreadable";
  const stays = outage && latest?.markdown ? (parsePage(latest.markdown).sections.find((x) => x.heading === pageHeadings[0])?.lines ?? []).filter((l) => l.trim() && owner(l) === "brain" && isDealLine(lineBody(l))) : [];
  const deal = outage && stays.length ? stays : freshDeal;
  const notYet = stopped ? NOT_ANSWERED : NOT_YET(facts.sources.length ? "nothing in this space's pages could be read." : "this space has no page to read yet.");
  if (ai) lines.stands = [...deal, ...ai.stands.map(w.claim)];
  else if (first) lines.stands = [...deal, notYet];
  if (lines.stands && !lines.stands.length) lines.stands = [EMPTY];
  const aiLines: Record<(typeof SECTIONS)[1 | 2 | 3 | 4], (a: AiSections) => Array<{ line: string; replaces: string | null }>> = {
    people: (a) => a.people.map((p) => ({ line: w.person(p), replaces: p.replaces })),
    asked: (a) => a.asked.map((c) => ({ line: w.asked(c), replaces: c.replaces })),
    proposed: (a) => a.proposed.map((c) => ({ line: w.claim(c), replaces: c.replaces })),
    open: (a) => a.open.map((c) => ({ line: w.claim(c), replaces: c.replaces })),
  };
  // What a section may rest on at all: an ask on a call record or a document that is not our own plan or what we sent;
  // a proposal on a sent version or a call record. With none read, the section says so, and nothing is guessed.
  const lacks: Partial<Record<Section, string>> = {
    ...([...readIs].some((is) => is !== "plan" && is !== "sent") ? {} : { asked: NO_ASK_SOURCE }),
    ...(readIs.has("sent") || readIs.has("call") ? {} : { proposed: NO_PROPOSAL_SOURCE }),
  };
  const turnedDown = page && !first ? await declined(db, page.id, identity.userId) : new Set<string>();
  // A person the page already lists is not proposed a second time in other words: only as a correction of their line.
  const listed = ` ${(latest?.markdown ? (parsePage(latest.markdown).sections.find((x) => x.heading === pageHeadings[1])?.lines ?? []) : []).join(" ").replace(/[^\p{L}\p{N}]+/gu, " ").toLowerCase()} `;
  const knownPerson = (name: string) => listed.includes(` ${name.replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase()} `);
  if (ai && !fresh) ai = { ...ai, people: ai.people.filter((p) => p.replaces || !knownPerson(p.name)) };
  for (const s of ["people", "asked", "proposed", "open"] as const) {
    const items = ai ? aiLines[s](ai) : [];
    if (first) lines[s] = ai ? (items.length ? items.map((i) => i.line) : [lacks[s] ?? EMPTY]) : [notYet];
    // A page written again: the brain's own lines only, and nothing a person turned down.
    else if (again && ai) {
      const kept = items.map((i) => i.line).filter((l) => !turnedDown.has(claimOf(l)));
      lines[s] = kept.length ? kept : [lacks[s] ?? EMPTY];
    }
    // Given whenever the model answered, even empty: a section never written is then written (./render.ts). One with
    // nothing it may rest on yet is left saying so.
    else if (ai && !lacks[s]) proposals[s] = items;
  }
  const firstPage = facts.firstPageAt ? formatDate(facts.firstPageAt, { timeZone }) : null;
  lines.timeline = [...(facts.timeline.length ? facts.timeline.map((t) => w.timeline(t, timeZone)) : [NO_TIMELINE(firstPage)]), "", w.rooms(space.slug)];

  // Delivery (H12): the brain's won lines, facts without AI; the section it first wrote one in on this page, if it did.
  const seven = new Set([...(headings ?? []), ...template.headings]);
  let startedUnder: string | null = null;
  for (const v of all) {
    if (!v.markdown?.includes(WON_PREFIX)) continue;
    const hit = parsePage(v.markdown).sections.find((x) => !seven.has(x.heading) && x.lines.some((l) => l.trim() && by.get(lineBody(l)) === "brain" && isWonLine(lineBody(l))));
    if (hit) {
      startedUnder = hit.heading;
      break;
    }
  }
  const delivery = { heading: template.delivery, lines: facts.delivery ? facts.delivery.map((d) => w.won(d, timeZone)) : null, startedUnder, start: !!heard };
  const front = template.front.replace(/\n---\n$/, space.fennecCompanyId ? `\ncompany: "[[fennec:company/${space.fennecCompanyId}|${space.name.replace(/[[\]|"\\]/g, " ")}]]"\n---\n` : "\n---\n");
  // The day the model last read the sources: today where it answered, else the day the page's status line says.
  const was = mine.find((l) => l.startsWith(STATUS_PREFIX));
  const readDay = ai || first ? day : ((was ? statusDays(was)?.read : null) ?? null);
  // Sources: each number with its page, once. The newest calls, sends and changes, and every page a line still cites
  // (so composed twice: what the page cites is known only once its lines are in place). A cited page that is no
  // longer one every reader reads keeps its number and loses its title.
  const sourcesOf = (cited: ReadonlyMap<number, { pageId: string; version: number }>): string[] => {
    const rows = new Map<number, string>();
    const citedPages = new Set([...cited.values()].map((c) => c.pageId));
    for (const s of facts.sourceLines) {
      const n = numberOf.get(s.cite.pageId);
      if (n && !rows.has(n) && (s.recent || citedPages.has(s.cite.pageId))) rows.set(n, w.source(s, n, timeZone));
    }
    for (const [n, at] of cited) {
      if (rows.has(n)) continue;
      const k = facts.known.get(at.pageId);
      rows.set(n, k ? w.source({ cite: { pageId: at.pageId, title: k.title, kind: k.kind, version: at.version, linked: true }, why: k.why }, n, timeZone) : w.gone(n));
    }
    const out = [...rows].sort((a, b) => a[0] - b[0]).map(([, line]) => line);
    return out.length ? out : [EMPTY];
  };
  const compose = (sources: string[]) =>
    composeOverview({
      latest: latest?.markdown ?? null,
      template,
      headings: headings && headings.length === SECTIONS.length ? headings : null,
      first,
      front,
      status: w.status(readDay),
      lines: { ...lines, sources },
      proposals,
      owner,
      declined: turnedDown,
      delivery,
      deal: outage ? undefined : deal,
    });
  const composed = compose(sourcesOf(numbersOn(compose(sourcesOf(new Map())).proposed, pageHeadings[SECTIONS.indexOf("sources")]!)));
  const done = await write(db, run, identity, { space, how, page, latest, title, cause: o.cause }, composed);
  // What the model's answer came to, for the run's log (ids and counts): how many claims were kept, how many were left
  // out and why. Recorded on the page once there is one.
  const recorded = done.pageId ?? page?.id ?? null;
  if (asked && recorded) {
    const unfit = Object.values(asked.dropped).reduce((t, n) => t + (n ?? 0), 0);
    const outcome = !ai ? (stopped === "wrong-shape" ? "wrong-shape" : "no-answer") : done.refused ? "refused" : fresh && how === "version" ? "written" : done.proposalId || done.pageProposalId ? "proposed" : asked.kept ? "written" : "not-behind";
    await recordQuestion(db, run, { pageId: recorded, set: asked.set, outcome, edits: asked.kept, unfit, reason: droppedWords(asked.dropped), refusal: done.refused });
  }
  // A deal Fennec files under another company now is written nowhere on the page: the run's log says so (second review),
  // unless a person's edit or decline kept the page, which the log says instead (third review).
  return { ...done, ai: ai ? "written" : stopped ? "stopped" : "none", reason: stopped ?? done.kept ?? (facts.stageWhy === "elsewhere" ? "deal-elsewhere" : null), missing: composed.missing };
}

/** Whether the brain may mark pages in the space: an edit right there (classifying asks for one). */
const mayEdit = async (db: DbOrTx, identity: Identity, spaceId: string) => {
  const sp = await getSpace(db, identity.viewer, { id: spaceId });
  return !!sp && canEditPages(sp);
};

/**
 * Writes what the run composed. Every version the brain writes is marked as outside text (`other`: it is drawn from
 * calls and documents written outside the organisation). Texts are compared without the days the brain stamps on
 * them (`withoutDays`), so a run that would change only a day writes and files nothing. A refusal of the write path is
 * answered (`refused`), never thrown, so the run stops and no retry asks the model again.
 */
async function write(
  db: Db,
  run: Run,
  identity: Identity,
  at: { space: { id: string; slug: string }; how: "version" | "proposal"; page: { id: string; audience: string | null } | null; latest: { number: number; markdown: string | null } | null; title: string; cause: PageCause },
  text: { direct: string; proposed: string },
): Promise<Written> {
  const { organisationId } = run;
  const spaceId = at.space.id;
  const key = (step: string) => `${run.id}:${spaceId}:overview:${step}`;
  const out: Written = { pageId: at.page?.id ?? null, version: at.latest?.number ?? null, proposalId: null, pageProposalId: null, kept: null, refused: null };
  const same = (a: string | null | undefined, b: string | null | undefined) => withoutDays(a ?? "") === withoutDays(b ?? "");

  if (!at.page || !at.latest) {
    if (at.how === "version") {
      await nextStep(db, run);
      try {
        // Made, marked as outside text and marked internal in one transaction: a page never stands unmarked, so a room
        // can never take it between the two.
        const made = await db.transaction(async (tx) => {
          const m = await createDocPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId: null, title: at.title, markdown: text.direct, idempotencyKey: key("made"), mcpSessionId: run.id, note: NOTE, pageKey: OVERVIEW_KEY }, tx);
          if (!m.ok) return m;
          await markUntrusted(tx, { organisationId, pageId: m.pageId, version: m.version }, "other");
          await classifyPage(tx, { viewer: identity.viewer, kind: "agent" }, m.pageId, { audience: "internal" }, "mcp");
          return m;
        });
        if (!made.ok) return { ...out, refused: made.reason };
        await recordItem(db, run, { kind: "version", spaceId, pageId: made.pageId, content: text.direct });
        return { ...out, pageId: made.pageId, version: made.version };
      } catch (err) {
        if (err instanceof KeyTakenError) return out;
        throw err;
      }
    }
    // Where AI only suggests: a proposed page, unless a person declined one with this key (asked for again only by a
    // person's Refresh), or the one waiting already says this, its days aside.
    const [declinedPage] = await db
      .select({ id: pageProposals.id })
      .from(pageProposals)
      .where(and(eq(pageProposals.organisationId, organisationId), eq(pageProposals.spaceId, spaceId), eq(pageProposals.pageKey, OVERVIEW_KEY), eq(pageProposals.status, "rejected")))
      .limit(1);
    if (declinedPage && at.cause !== "asked") return { ...out, kept: "declined" };
    const [waiting] = await db
      .select({ id: pageProposals.id, markdown: pageProposals.markdown })
      .from(pageProposals)
      .where(and(eq(pageProposals.organisationId, organisationId), eq(pageProposals.spaceId, spaceId), eq(pageProposals.pageKey, OVERVIEW_KEY), eq(pageProposals.status, "open"), eq(pageProposals.proposerId, identity.userId)))
      .limit(1);
    if (waiting && same(waiting.markdown, text.direct)) return { ...out, pageProposalId: waiting.id };
    await nextStep(db, run);
    const proposed = await proposeNewPage({ actor: identity.actor, viewer: identity.viewer, spaceId, parentId: null, title: at.title, markdown: text.direct, note: NOTE, pageKey: OVERVIEW_KEY, idempotencyKey: key("proposed-page"), mcpSessionId: run.id });
    if (!proposed.ok) return { ...out, refused: proposed.reason };
    if (!proposed.unchanged) await recordItem(db, run, { kind: "page-proposal", spaceId, proposalId: proposed.proposalId, content: text.direct });
    return { ...out, pageProposalId: proposed.proposalId };
  }

  const pageId = at.page.id;
  // An overview no one marked (a proposed page a person accepted, a copy of the starter, a mark that failed): internal,
  // as an agent may make a page more restricted. A person who wants it in a room marks it for clients.
  // Where the brain may not mark it (AI only suggests here), its proposal says so: the agent is given no right for it.
  let unmarked = false;
  if (at.page.audience === null) {
    if (await mayEdit(db, identity, spaceId)) await classifyPage(db, { viewer: identity.viewer, kind: "agent" }, pageId, { audience: "internal" }, "mcp");
    else unmarked = true;
  }
  let base = at.latest.number;
  let now = at.latest.markdown ?? "";
  // Written where the brain's own lines change, or where a proposal follows (so it is filed on a version of today's text).
  if (at.how === "version" && (!same(text.direct, now) || !same(text.proposed, text.direct))) {
    await nextStep(db, run);
    const wrote = await writeOrPropose({ actor: identity.actor, organisationId, pageId, baseVersion: base, markdown: text.direct, channel: "mcp", idempotencyKey: key("direct"), mcpSessionId: run.id, note: NOTE });
    if (!wrote.ok) return { ...out, refused: wrote.reason };
    if (wrote.outcome === "proposed") {
      await recordItem(db, run, { kind: "proposal", spaceId, pageId, proposalId: wrote.proposalId, content: text.direct });
      return { ...out, proposalId: wrote.proposalId };
    }
    if (wrote.outcome !== "unchanged") {
      // A clash saves the brain's text as a version too (lib/write/write.ts), its clashes left for a person in the live doc.
      await markUntrusted(db, { organisationId, pageId, version: wrote.version }, "other");
      await recordItem(db, run, { kind: "version", spaceId, pageId, content: text.direct });
      if (wrote.outcome === "clash") out.kept = "person-edited";
      base = wrote.version;
      out.version = wrote.version;
      now = (await db.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, base))))[0]?.markdown ?? "";
    }
  }
  if (same(text.proposed, text.direct) && at.how === "version") return out;
  // Merged into a live doc a person is editing: the proposal was built on the text before their edits, and filed on the
  // merged version it would read as taking them out. It waits for the next run, which builds on what they wrote.
  if (at.how === "version" && !same(now, text.direct)) return out;
  if (same(text.proposed, now)) return out;
  // The brain's proposal waiting on the page already says this, its days aside: nothing new to file.
  const [mine] = await db.select({ id: proposals.id, markdown: proposals.markdown }).from(proposals).where(and(eq(proposals.pageId, pageId), eq(proposals.proposerId, identity.userId), eq(proposals.status, "open"))).orderBy(desc(proposals.createdAt)).limit(1);
  if (mine && same(mine.markdown, text.proposed)) return { ...out, proposalId: mine.id };
  await nextStep(db, run);
  const filed = await proposeEdit({ actor: identity.actor, organisationId, pageId, baseVersion: base, markdown: text.proposed, note: unmarked ? `${PROPOSAL_NOTE} ${UNMARKED_NOTE}` : PROPOSAL_NOTE, idempotencyKey: key("proposal"), mcpSessionId: run.id }, db);
  if (!filed.ok) return filed.reason === "no-change" ? out : { ...out, refused: filed.reason };
  await recordItem(db, run, { kind: "proposal", spaceId, pageId, proposalId: filed.proposalId, content: text.proposed });
  // Only now that the newer one is filed are the older ones withdrawn, their text with them.
  await withdrawOwn(db, identity, organisationId, pageId, filed.proposalId);
  return { ...out, proposalId: filed.proposalId };
}
