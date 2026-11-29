/**
 * The brain's run log (B1; 0064). Every run is one `brain_runs` row, ids and counts only:
 *
 * - **Begun once per slot.** A run is keyed by its capability and slot (a call's delivery, a space's week): a slot a
 *   run finished, or stopped at its cap or Admin's limit, is never run again, so a retried job or a second worker
 *   makes nothing twice. A run that failed, or one left running by a process that died, is taken over by the next
 *   attempt under the same id, so its writes stay one session.
 * - **One session.** The run's id (`brn_`) is the MCP session id on every write it makes (channel `mcp`, through the
 *   functions MCP's own tools call), so history names the run and one `revert_ai_session` undoes it.
 * - **What it read, made and spent.** The versions it read (ids; `lib/brain/context.ts` records each as it reads),
 *   what it made (`brain_items`, with a hash of what it said), and its model calls with the gateway's token counts,
 *   a failed call's included where the gateway reported them, and why its latest call failed, if it did
 *   (`ai_failure`, 0075). Never a price: Library keeps no budget.
 * - **What each question came to** (`questions`, 0080): per question to the model, the page, the versions read for
 *   it (hashed), the outcome, how many of its edits fit the page and how many did not, and the model's one-line
 *   reason. Never the page's text.
 * - **Seen by admins,** on Settings, Brain and over MCP (`brain_runs`), with the titles of what it read and made that
 *   the admin may open, and kept for the organisation's `run_log_days`.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { AiFailure } from "@/lib/ai/complete";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainItems, brainRuns, pages, spaces, versions, type BrainCapability, type BrainItemKind, type BrainRunStatus, type QuestionOutcome, type QuestionRecord } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { CAPABILITIES } from "./settings";

/** A run left `running` this long by a process that died is taken over by the next attempt at its slot. */
export const RUN_LEASE_MS = 10 * 60_000;

export interface Run {
  id: string;
  organisationId: string;
  capability: BrainCapability;
  spaceId: string | null;
  actorId: string;
  /** The most steps it may take: things written plus model calls. */
  cap: number;
}

/** Why a run stopped short: the cap, Admin's limit, the switch or the identity; for a failed model call, why it failed. */
export class RunStopped extends Error {
  constructor(
    readonly reason: "cap" | "limited" | "switched-off" | "space-off" | "ai-off" | "identity" | "unavailable",
    readonly failure: AiFailure | null = null,
  ) {
    super(`run stopped: ${reason}`);
  }
}

export const contentHash = (text: string): string => createHash("sha256").update(text).digest("hex");

/**
 * Begins the slot's run, or null when the slot already ran (or another worker holds it now). A failed run, or one
 * whose process died, is taken over under the same id.
 */
export async function beginRun(
  db: DbOrTx,
  input: { organisationId: string; capability: BrainCapability; slot: string; actorId: string; spaceId?: string | null; cap?: number },
): Promise<Run | null> {
  const id = newId("brn");
  const stale = new Date(Date.now() - RUN_LEASE_MS);
  const rows = (await db.execute(sql`
    INSERT INTO brain_runs (id, organisation_id, capability, space_id, slot, actor_id)
    VALUES (${id}, ${input.organisationId}, ${input.capability}, ${input.spaceId ?? null}, ${input.slot}, ${input.actorId})
    ON CONFLICT (organisation_id, capability, slot) DO UPDATE
       SET status = 'running', reason = NULL, finished_at = NULL, started_at = now(), actor_id = EXCLUDED.actor_id
     WHERE brain_runs.status = 'failed' OR (brain_runs.status = 'running' AND brain_runs.started_at < ${stale.toISOString()}::timestamptz)
    RETURNING id, space_id`)) as unknown as Array<{ id: string; space_id: string | null }>;
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, organisationId: input.organisationId, capability: input.capability, spaceId: row.space_id, actorId: input.actorId, cap: input.cap ?? CAPABILITIES[input.capability].defaultCap };
}

/** Steps taken so far: things written plus model calls. */
async function steps(db: DbOrTx, run: Run): Promise<number> {
  const [r] = await db.select({ made: brainRuns.made, calls: brainRuns.aiCalls }).from(brainRuns).where(eq(brainRuns.id, run.id));
  return (r?.made ?? 0) + (r?.calls ?? 0);
}

/** Throws `RunStopped("cap")` when the run has no step left; call before each write or model call. */
export async function nextStep(db: DbOrTx, run: Run): Promise<void> {
  if ((await steps(db, run)) >= run.cap) throw new RunStopped("cap");
}

/** The versions a run read, by id, added to what it read before. */
export async function recordRead(db: DbOrTx, run: Run, versionIds: string[]): Promise<void> {
  if (!versionIds.length) return;
  await db.execute(sql`
    UPDATE brain_runs SET read_version_ids = ARRAY(SELECT DISTINCT unnest(read_version_ids || ARRAY[${sql.join(versionIds.map((v) => sql`${v}`), sql`, `)}]::text[]))
     WHERE id = ${run.id}`);
}

/** Why a model call failed (0075's `ai_failure`), in words an admin reads on Settings, Brain. */
export const AI_FAILURE_WORDS = {
  "cut-off": "the answer was cut off at its length limit",
  empty: "the model answered with nothing",
  "wrong-shape": "the answer was not in the shape asked for",
  refused: "the model declined to answer",
  limited: "Foxden Admin's limit for AI was reached",
  unreachable: "the AI service could not be reached",
} as const satisfies Record<AiFailure, string>;
export type { AiFailure };

/** What each question to the model came to (0080's `questions`), in words an admin reads on Settings, Brain. */
export const QUESTION_OUTCOMES = {
  "not-behind": "not behind: nothing to correct",
  written: "edits written",
  proposed: "edits suggested for a person to review",
  partial: "some edits fit and were suggested for a person to review; the rest did not fit",
  unfit: "edits that did not fit the page",
  "wrong-shape": "an answer not in the shape asked for",
  refused: "edits the page did not take",
  "no-answer": "no answer",
} as const satisfies Record<QuestionOutcome, string>;
export type { QuestionOutcome, QuestionRecord };

/** One question the run asked and what came of it (0080): ids and counts, and the model's one-line reason. */
export async function recordQuestion(db: DbOrTx, run: Run, q: QuestionRecord): Promise<void> {
  const entry = { ...q, reason: q.reason ? q.reason.replace(/\s+/g, " ").trim().slice(0, 200) || null : null };
  await db.execute(sql`UPDATE brain_runs SET questions = coalesce(questions, '[]'::jsonb) || jsonb_build_array(${JSON.stringify(entry)}::jsonb) WHERE id = ${run.id}`);
}

/** One model call and what the gateway said it took; for a failed one, why it failed (cleared by one that answers). */
export async function recordCall(db: DbOrTx, run: Run, usage: { inputTokens?: number; outputTokens?: number } = {}, failure?: AiFailure): Promise<void> {
  await db
    .update(brainRuns)
    .set({
      aiCalls: sql`${brainRuns.aiCalls} + 1`,
      inputTokens: sql`${brainRuns.inputTokens} + ${usage.inputTokens ?? 0}`,
      outputTokens: sql`${brainRuns.outputTokens} + ${usage.outputTokens ?? 0}`,
      aiFailure: failure ?? null,
    })
    .where(eq(brainRuns.id, run.id));
}

export interface ItemInput {
  kind: BrainItemKind;
  spaceId?: string | null;
  pageId?: string | null;
  versionId?: string | null;
  proposalId?: string | null;
  /** What it said, hashed: a later run can tell the same suggestion from a new one. */
  content?: string | null;
}

/** Something the run made. Counts as one step. */
export async function recordItem(db: DbOrTx, run: Run, item: ItemInput): Promise<void> {
  await db.insert(brainItems).values({
    id: newId("bit"),
    organisationId: run.organisationId,
    runId: run.id,
    kind: item.kind,
    spaceId: item.spaceId ?? null,
    pageId: item.pageId ?? null,
    versionId: item.versionId ?? null,
    proposalId: item.proposalId ?? null,
    contentHash: item.content == null ? null : contentHash(item.content),
  });
  await db.update(brainRuns).set({ made: sql`${brainRuns.made} + 1` }).where(eq(brainRuns.id, run.id));
}

/** Whether any run of this capability already made something with this content, in the organisation. */
export async function madeBefore(db: DbOrTx, organisationId: string, content: string): Promise<boolean> {
  const [hit] = await db.select({ id: brainItems.id }).from(brainItems).where(and(eq(brainItems.organisationId, organisationId), eq(brainItems.contentHash, contentHash(content)))).limit(1);
  return !!hit;
}

/** Ends a run: done, stopped short (with its reason) or failed (tried again by the next attempt at its slot). */
export async function finishRun(db: DbOrTx, run: Run, status: Exclude<BrainRunStatus, "running">, reason: string | null = null): Promise<void> {
  await db.update(brainRuns).set({ status, reason, finishedAt: new Date() }).where(eq(brainRuns.id, run.id));
}

export interface RunView {
  id: string;
  capability: BrainCapability;
  space: { id: string; name: string } | null;
  status: BrainRunStatus;
  reason: string | null;
  /** Why its latest model call failed (an {@link AiFailure}); null when it answered, or none was made. */
  aiFailure: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  /** What it read: each version the viewer may open, by its page's title, and how many they may not. */
  read: Array<{ pageId: string; title: string; version: number }>;
  readHidden: number;
  /** What it made, each with its page's title where the viewer may open it. */
  made: Array<{ kind: BrainItemKind; pageId: string | null; title: string | null; versionId: string | null; proposalId: string | null }>;
  /**
   * Each question it asked the model, in order (0080; empty for a run before it): the page, named where the viewer may
   * open it (else counted with no title and no reason, as `made` does), what came of it, and the model's reason.
   */
  questions: Array<{ pageId: string | null; title: string | null; outcome: QuestionOutcome; edits: number; unfit: number; reason: string | null; refusal: string | null }>;
  spent: { aiCalls: number; inputTokens: number; outputTokens: number };
}

export interface RunFilter {
  capability?: BrainCapability;
  spaceId?: string;
  runId?: string;
  limit?: number;
}

export const RUNS_MAX = 100;

/**
 * The organisation's recent runs, newest first, for an admin. Titles are only of pages the admin may open: a run
 * that read a page in a space they cannot read counts it in `readHidden`, never names it.
 */
export async function listRuns(db: DbOrTx, admin: Viewer, filter: RunFilter = {}): Promise<RunView[]> {
  const where = and(
    eq(brainRuns.organisationId, admin.organisationId),
    filter.capability ? eq(brainRuns.capability, filter.capability) : undefined,
    filter.spaceId ? eq(brainRuns.spaceId, filter.spaceId) : undefined,
    filter.runId ? eq(brainRuns.id, filter.runId) : undefined,
  );
  const runs = await db.select().from(brainRuns).where(where).orderBy(desc(brainRuns.startedAt), desc(brainRuns.id)).limit(Math.min(Math.max(filter.limit ?? 20, 1), RUNS_MAX));
  if (!runs.length) return [];
  const runIds = runs.map((r) => r.id);
  const items = await db.select().from(brainItems).where(inArray(brainItems.runId, runIds)).orderBy(brainItems.createdAt);
  const readIds = [...new Set(runs.flatMap((r) => r.readVersionIds))];
  const pageIds = [...new Set([...items.map((i) => i.pageId), ...runs.flatMap((r) => (r.questions ?? []).map((q) => q.pageId))].filter((p): p is string => !!p))];
  const spaceIds = [...new Set(runs.map((r) => r.spaceId).filter((s): s is string => !!s))];

  const readable = readableSpace(admin);
  const readRows = readIds.length
    ? await db
        .select({ versionId: versions.id, number: versions.number, pageId: pages.id, title: pages.title })
        .from(versions)
        .innerJoin(pages, and(eq(pages.organisationId, versions.organisationId), eq(pages.id, versions.pageId)))
        .innerJoin(spaces, and(eq(spaces.organisationId, pages.organisationId), eq(spaces.id, pages.spaceId)))
        .where(and(inArray(versions.id, readIds), readable))
    : [];
  const byVersion = new Map(readRows.map((r) => [r.versionId, r]));
  const pageRows = pageIds.length
    ? await db
        .select({ id: pages.id, title: pages.title })
        .from(pages)
        .innerJoin(spaces, and(eq(spaces.organisationId, pages.organisationId), eq(spaces.id, pages.spaceId)))
        .where(and(inArray(pages.id, pageIds), readable))
    : [];
  const titles = new Map(pageRows.map((p) => [p.id, p.title]));
  const spaceRows = spaceIds.length ? await db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(inArray(spaces.id, spaceIds), readable)) : [];
  const spaceNames = new Map(spaceRows.map((s) => [s.id, s.name]));

  return runs.map((r) => {
    const seen = r.readVersionIds.map((v) => byVersion.get(v)).filter((v): v is NonNullable<typeof v> => !!v);
    return {
      id: r.id,
      capability: r.capability,
      space: r.spaceId && spaceNames.has(r.spaceId) ? { id: r.spaceId, name: spaceNames.get(r.spaceId)! } : null,
      status: r.status,
      reason: r.reason,
      aiFailure: r.aiFailure,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      read: seen.map((v) => ({ pageId: v.pageId, title: v.title, version: v.number })),
      readHidden: r.readVersionIds.length - seen.length,
      made: items
        .filter((i) => i.runId === r.id)
        .map((i) => {
          const title = i.pageId ? (titles.get(i.pageId) ?? null) : null;
          // A page the admin may not open is counted, never named.
          return { kind: i.kind, pageId: title ? i.pageId : null, title, versionId: title ? i.versionId : null, proposalId: i.proposalId };
        }),
      questions: (r.questions ?? []).map((q) => {
        // The reason speaks of the page and the pages beside it: shown only with its title.
        const title = titles.get(q.pageId) ?? null;
        return { pageId: title ? q.pageId : null, title, outcome: q.outcome, edits: q.edits, unfit: q.unfit, reason: title ? q.reason : null, refusal: q.refusal ?? null };
      }),
      spent: { aiCalls: r.aiCalls, inputTokens: r.inputTokens, outputTokens: r.outputTokens },
    };
  });
}

/** Runs older than their organisation's `run_log_days` (90 until an admin sets it) go, with what they made. */
export async function sweepRuns(db: Db, now = new Date()): Promise<number> {
  const gone = (await db.execute(sql`
    DELETE FROM brain_runs r
     USING (SELECT o.id, coalesce(b.run_log_days, 90) AS days FROM organisations o LEFT JOIN brain_org_settings b ON b.organisation_id = o.id) k
     WHERE r.organisation_id = k.id AND r.status <> 'running'
       AND r.started_at < ${now.toISOString()}::timestamptz - make_interval(days => k.days)
    RETURNING r.id`)) as unknown as unknown[];
  return gone.length;
}
