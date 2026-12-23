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
 * - **Kept** for the organisation's `run_log_days`.
 */
import { eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { AiFailure } from "@/lib/ai/complete";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainItems, brainRuns, type BrainCapability, type BrainItemKind, type BrainRunStatus, type QuestionRecord } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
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

export type { AiFailure };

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

/** Ends a run: done, stopped short (with its reason) or failed (tried again by the next attempt at its slot). */
export async function finishRun(db: DbOrTx, run: Run, status: Exclude<BrainRunStatus, "running">, reason: string | null = null): Promise<void> {
  await db.update(brainRuns).set({ status, reason, finishedAt: new Date() }).where(eq(brainRuns.id, run.id));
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
