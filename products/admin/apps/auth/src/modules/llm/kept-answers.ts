import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { GATEWAY_IN_PROGRESS_RETRY_AFTER_SECONDS, GATEWAY_REPLAY_HEADER } from "@codefox/shared/ai/core.ts";
import { IMAGE_VENDOR_TIMEOUT_MS } from "@codefox/shared/ai/image.ts";
import type { DbOrTx } from "@/db/client";
import { llmKeptAnswers, llmUsage } from "@/db/schema";
import { offersReplay } from "./readiness";
import { TIMEOUT_CEILING_MS } from "./service";

/**
 * A repeat sends the same request id, so work is never billed twice. It is answered by the first call:
 * - kept (`keepForRepeat`, a final answer): that answer as it was sent, only to the same app, request id AND
 * person;
 * - still running (`started`, younger than {@link STALE_STARTED_MS}): 409 `in_progress` with `Retry-After`;
 * - anything else: 409 `duplicate_request`.
 * This is the one exception to "the prompt and the picture are never stored". Kept is only the final answer,
 * for {@link KEPT_ANSWER_MINUTES} minutes, then deleted by {@link purgeKeptAnswers}. Never the prompt, never
 * read for anything else, never shown or logged.
 * The answer is kept BEFORE the usage row is finished, and {@link findRepeat} reads both in one statement, so
 * a repeat never sees a finished row whose answer was about to be kept.
 */

export const KEPT_ANSWER_MINUTES = 25;
export const KEPT_SWEEP_MINUTES = 5;
const KEPT_ANSWER_MAX_MINUTES = KEPT_ANSWER_MINUTES + KEPT_SWEEP_MINUTES;

/** By the database's clock. A constant, so it is written into the statement, not bound. */
const keptSince = sql.raw(`now() - interval '${KEPT_ANSWER_MINUTES} minutes'`);

/**
 * The longest vendor budget any gateway route gives, and a minute's margin. An older `started` row's process
 * died, so a repeat gets `duplicate_request`, not `in_progress` for ever.
 */
export const STALE_STARTED_MS = Math.max(TIMEOUT_CEILING_MS, IMAGE_VENDOR_TIMEOUT_MS) + 60_000;
const staleBefore = sql.raw(`now() - interval '${Math.round(STALE_STARTED_MS / 1000)} seconds'`);

/**
 * A success (200) or a refusal of what was asked (422). Never a timeout, a busy vendor or an outage, whose
 * outcome a second ask could change.
 */
export function isFinalAnswer(status: number): boolean {
  return status === 200 || status === 422;
}

/** A call for nobody in particular is never kept, so "nobody" never matches "nobody". */
export const keepsAnswer = (call: { app: AppId; asked: boolean | undefined; externalUserId: string | null }, status: number): boolean =>
  call.asked === true && offersReplay(call.app) && call.externalUserId !== null && isFinalAnswer(status);

export type Repeat =
  | { kind: "replay"; status: number; answer: string }
  | { kind: "in_progress" }
  | { kind: "duplicate" };

/**
 * Null when Admin has never seen the id. One statement, so the usage row and the kept answer come from one
 * snapshot.
 */
export async function findRepeat(db: DbOrTx, app: AppId, requestId: string, externalUserId: string | null): Promise<Repeat | null> {
  const rows = await db
    .select({
      usageStatus: llmUsage.status,
      stale: sql<boolean>`${llmUsage.startedAt} < ${staleBefore}`,
      keptStatus: llmKeptAnswers.status,
      answer: llmKeptAnswers.answer,
    })
    .from(llmUsage)
    .leftJoin(
      llmKeptAnswers,
      and(
        eq(llmKeptAnswers.app, llmUsage.app),
        eq(llmKeptAnswers.requestId, llmUsage.requestId),
        // The same person only: a call that named nobody is never answered from a kept answer.
        externalUserId === null ? sql`false` : eq(llmKeptAnswers.externalUserId, externalUserId),
        gt(llmKeptAnswers.createdAt, keptSince),
      ),
    )
    .where(and(eq(llmUsage.app, app), eq(llmUsage.requestId, requestId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.keptStatus !== null && row.answer !== null) return { kind: "replay", status: row.keptStatus, answer: row.answer };
  return row.usageStatus === "started" && !row.stale ? { kind: "in_progress" } : { kind: "duplicate" };
}

export interface KeptAnswer {
  app: AppId;
  requestId: string;
  /** A kept answer answers only that person again. Null: never replayed. */
  externalUserId: string | null;
  status: number;
  answer: string;
}

/**
 * The route checks {@link keepsAnswer} first. **Best-effort**: a failed keep never fails the answer, and only
 * costs a repeat its replay.
 */
export async function keepAnswer(db: DbOrTx, kept: KeptAnswer): Promise<void> {
  try {
    await db.delete(llmKeptAnswers).where(lt(llmKeptAnswers.createdAt, keptSince));
    await db.insert(llmKeptAnswers).values(kept).onConflictDoNothing();
  } catch (error) {
    // The app and the code only: never the answer.
    console.error(`[llm-gateway] keeping an answer failed app=${kept.app} status=${kept.status}`, error instanceof Error ? error.name : "error");
  }
}

/**
 * Run by the router's loop (`modules/suite-events/router.ts`), so an answer never waits for a next keep that
 * may not come. Returns the number deleted.
 */
export async function purgeKeptAnswers(db: DbOrTx): Promise<number> {
  const gone = await db.delete(llmKeptAnswers).where(lt(llmKeptAnswers.createdAt, keptSince)).returning({ app: llmKeptAnswers.app });
  return gone.length;
}

export const REPLAY_HEADERS = { "content-type": "application/json", "cache-control": "no-store", [GATEWAY_REPLAY_HEADER]: "1" } as const;

export const IN_PROGRESS_HEADERS = { "retry-after": String(GATEWAY_IN_PROGRESS_RETRY_AFTER_SECONDS) } as const;

export function replayedErrorCode(answer: string): string {
  try {
    const code = (JSON.parse(answer) as { error?: unknown }).error;
    return typeof code === "string" ? code : "upstream_error";
  } catch {
    return "upstream_error";
  }
}
