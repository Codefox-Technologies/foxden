import { and, eq, isNull, lte, sql as dsql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { retryAtSql } from "@codefox/shared/jobs/retry-sql.ts";
import { deriveToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import { sha256Hex } from "@/common/crypto";
import type { DbOrTx } from "@/db/client";
import {
  acquisitionCampaigns,
  acquisitionIngestionBatches,
  acquisitionRunObservationRevisions,
  acquisitionRuns,
  acquisitionSourceStates,
} from "@/db/schema";
import { campaignSnapshot, ingestObservation } from "./service";
import {
  ACQUISITION_CONTRACT_VERSION,
  type AcquisitionObservationInput,
  type AcquisitionRunCompletion,
} from "./validation";

const LEASE_MS = 10 * 60_000;
const MAX_RUN_MS = 45 * 60_000;
const DEFAULT_THROTTLE_COOLDOWN_MS = 6 * 60 * 60_000;

/**
 * Per-campaign retry backoff after a failed run: 30 min, doubling on each
 * consecutive failure, capped at 24 h. Single source for both the JS path
 * (completeAcquisitionRun) and the set-based SQL in abandonStaleRuns below: the
 * suite's shared retry policy, which writes both. `consecutiveFailures` is the
 * count before this failure, so the policy's attempt is one more.
 */
const RUN_RETRY: RetryPolicy = { baseMs: 30 * 60_000, capMs: 24 * 60 * 60_000 };
export function runBackoffMinutes(consecutiveFailures: number): number {
  return retryDelayMs(RUN_RETRY, consecutiveFailures + 1) / 60_000;
}

interface AcquisitionLeaseRequest {
  workerId: string;
  workerVersion?: string;
  contractVersions: number[];
  sourceTypes: "linkedin_jobs"[];
}

interface AcquisitionLease {
  runId: string;
  leaseToken: string;
  leaseExpiresAt: string;
  campaign: ReturnType<typeof campaignSnapshot>;
  campaignRevisionId: string | null;
}

export async function abandonStaleRuns(tx: DbOrTx, now = new Date()): Promise<number> {
  const stale = await tx
    .update(acquisitionRuns)
    .set({
      status: "abandoned",
      finishedAt: now,
      errorCode: "lease_expired",
      errorSummary: "Worker heartbeat lease expired",
      deliveryState: "delivery_pending",
    })
    .where(and(eq(acquisitionRuns.status, "running"), lte(acquisitionRuns.leaseExpiresAt, now)))
    .returning({ campaignId: acquisitionRuns.campaignId });
  for (const run of stale) {
    await tx
      .update(acquisitionCampaigns)
      .set({
        consecutiveFailures: dsql`${acquisitionCampaigns.consecutiveFailures} + 1`,
        nextRunAt: retryAtSql(RUN_RETRY, dsql`${acquisitionCampaigns.consecutiveFailures} + 1`),
        updatedAt: now,
      })
      .where(eq(acquisitionCampaigns.id, run.campaignId));
  }
  return stale.length;
}

export async function leaseDueCampaign(
  tx: DbOrTx,
  request: AcquisitionLeaseRequest,
  leaseRequestKey: string,
  now = new Date(),
): Promise<AcquisitionLease | null> {
  if (!request.contractVersions.includes(ACQUISITION_CONTRACT_VERSION)) return null;
  if (!request.sourceTypes.includes("linkedin_jobs")) return null;
  await tx.execute(
    dsql`SELECT pg_advisory_xact_lock(hashtext('codefox-acquisition-global-lease'))`,
  );
  await abandonStaleRuns(tx, now);
  const sourceState = (await tx.select().from(acquisitionSourceStates)
    .where(eq(acquisitionSourceStates.sourceType, "linkedin_jobs")).limit(1))[0];
  if (sourceState?.cooldownUntil && sourceState.cooldownUntil > now) return null;

  const replay = (
    await tx
      .select()
      .from(acquisitionRuns)
      .where(eq(acquisitionRuns.leaseRequestKey, leaseRequestKey))
      .limit(1)
  )[0];
  if (replay) {
    if (replay.workerId !== request.workerId) throw new Error("idempotency_conflict");
    if (replay.status !== "running" || replay.leaseExpiresAt <= now) {
      throw new Error("lease_request_expired");
    }
    const leaseToken = deriveToken(leaseRequestKey, "acquisition-lease");
    return {
      runId: replay.id,
      leaseToken,
      leaseExpiresAt: replay.leaseExpiresAt.toISOString(),
      campaign: replay.campaignSnapshot,
      campaignRevisionId: replay.campaignRevisionId,
    };
  }

  const ids = await tx.execute(dsql`
    SELECT c.id
    FROM acquisition_campaigns c
    WHERE c.enabled = true
      AND c.archived_at IS NULL
      AND c.source_type = 'linkedin_jobs'
      AND c.next_run_at IS NOT NULL
      AND c.next_run_at <= ${now.toISOString()}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM acquisition_runs r
        WHERE r.campaign_id = c.id AND r.status = 'running'
      )
    ORDER BY c.next_run_at ASC
    LIMIT 1
    FOR UPDATE OF c SKIP LOCKED
  `);
  const id = (ids as unknown as Array<{ id: string }>)[0]?.id;
  if (!id) return null;
  const campaign = (
    await tx.select().from(acquisitionCampaigns).where(eq(acquisitionCampaigns.id, id)).limit(1)
  )[0];
  if (!campaign) return null;

  const leaseToken = deriveToken(leaseRequestKey, "acquisition-lease");
  const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
  const runId = newId("acqrun");
  await tx.insert(acquisitionRuns).values({
    id: runId,
    campaignId: campaign.id,
    campaignRevisionId: campaign.currentRevisionId,
    campaignSnapshot: campaignSnapshot(campaign),
    workerId: request.workerId,
    workerVersion: request.workerVersion ?? null,
    leaseRequestKey,
    leaseTokenHash: hashToken(leaseToken, "acquisition-lease"),
    leaseExpiresAt,
    lastHeartbeatAt: now,
    startedAt: now,
  });
  await tx
    .update(acquisitionCampaigns)
    .set({ lastRunAt: now, updatedAt: now })
    .where(eq(acquisitionCampaigns.id, campaign.id));
  return {
    runId,
    leaseToken,
    leaseExpiresAt: leaseExpiresAt.toISOString(),
    campaign: campaignSnapshot(campaign),
    campaignRevisionId: campaign.currentRevisionId,
  };
}

async function lockRun(tx: DbOrTx, runId: string): Promise<void> {
  await tx.execute(dsql`SELECT id FROM acquisition_runs WHERE id = ${runId} FOR UPDATE`);
}

function assertRunToken(run: typeof acquisitionRuns.$inferSelect, leaseToken: string): void {
  if (run.leaseTokenHash !== hashToken(leaseToken, "acquisition-lease")) {
    throw new Error("invalid_lease_token");
  }
}

async function requireLease(
  tx: DbOrTx,
  runId: string,
  leaseToken: string,
  now: Date,
) {
  const run = (
    await tx.select().from(acquisitionRuns).where(eq(acquisitionRuns.id, runId)).limit(1)
  )[0];
  if (!run) throw new Error("run_not_found");
  assertRunToken(run, leaseToken);
  if (run.status !== "running") throw new Error("run_not_active");
  if (run.leaseExpiresAt <= now) throw new Error("lease_expired");
  if (now.getTime() - run.startedAt.getTime() > MAX_RUN_MS) throw new Error("run_time_limit");
  return run;
}

export async function heartbeatRun(
  tx: DbOrTx,
  runId: string,
  input: {
    leaseToken: string;
    sequence: number;
    progress: {
      queryCount: number;
      fetchedCount: number;
      deliveredCount: number;
      failedCount: number;
      estimatedRequestCount?: number;
      actualRequestCount?: number;
      spoolDepth?: number;
      oldestSpoolAgeSeconds?: number;
    };
  },
  now = new Date(),
): Promise<{ leaseExpiresAt: string; replay: boolean }> {
  await lockRun(tx, runId);
  const run = await requireLease(tx, runId, input.leaseToken, now);
  if (input.sequence <= run.heartbeatSequence) {
    return { leaseExpiresAt: run.leaseExpiresAt.toISOString(), replay: true };
  }
  const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
  await tx
    .update(acquisitionRuns)
    .set({
      heartbeatSequence: input.sequence,
      lastHeartbeatAt: now,
      leaseExpiresAt,
      queryCount: Math.max(run.queryCount, input.progress.queryCount ?? 0),
      fetchedCount: Math.max(run.fetchedCount, input.progress.fetchedCount ?? 0),
      deliveredCount: Math.max(run.deliveredCount, input.progress.deliveredCount ?? 0),
      failedCount: Math.max(run.failedCount, input.progress.failedCount ?? 0),
      estimatedRequestCount: Math.max(run.estimatedRequestCount, input.progress.estimatedRequestCount ?? 0),
      actualRequestCount: Math.max(run.actualRequestCount, input.progress.actualRequestCount ?? 0),
      spoolDepth: input.progress.spoolDepth ?? run.spoolDepth,
      oldestSpoolAgeSeconds: input.progress.oldestSpoolAgeSeconds ?? run.oldestSpoolAgeSeconds,
    })
    .where(eq(acquisitionRuns.id, runId));
  return { leaseExpiresAt: leaseExpiresAt.toISOString(), replay: false };
}

interface ObservationBatchInput {
  leaseToken: string;
  contractVersion: number;
  sequence: number;
  observations: AcquisitionObservationInput[];
}

interface ObservationBatchResult {
  replay: boolean;
  inserted: number;
  updated: number;
  duplicate: number;
  invalid: number;
  errors: Array<{ index: number; code: string }>;
}

export async function ingestObservationBatch(
  tx: DbOrTx,
  runId: string,
  idempotencyKey: string,
  rawBody: string,
  input: ObservationBatchInput,
  now = new Date(),
): Promise<ObservationBatchResult> {
  const runReference = (
    await tx
      .select({ campaignId: acquisitionRuns.campaignId })
      .from(acquisitionRuns)
      .where(eq(acquisitionRuns.id, runId))
      .limit(1)
  )[0];
  if (!runReference) throw new Error("run_not_found");
  await tx.execute(
    dsql`SELECT id FROM acquisition_campaigns WHERE id = ${runReference.campaignId} FOR KEY SHARE`,
  );
  await lockRun(tx, runId);
  const payloadHash = sha256Hex(rawBody);
  const priorByKey = (
    await tx
      .select()
      .from(acquisitionIngestionBatches)
      .where(eq(acquisitionIngestionBatches.idempotencyKey, idempotencyKey))
      .limit(1)
  )[0];
  const priorBySequence = (
    await tx
      .select()
      .from(acquisitionIngestionBatches)
      .where(
        and(
          eq(acquisitionIngestionBatches.runId, runId),
          eq(acquisitionIngestionBatches.sequence, input.sequence),
        ),
      )
      .limit(1)
  )[0];
  const prior = priorByKey ?? priorBySequence;
  const run = (
    await tx.select().from(acquisitionRuns).where(eq(acquisitionRuns.id, runId)).limit(1)
  )[0];
  if (!run) throw new Error("run_not_found");
  assertRunToken(run, input.leaseToken);
  if (prior) {
    if (prior.runId !== runId) throw new Error("idempotency_conflict");
    if (prior.payloadHash !== payloadHash) throw new Error("idempotency_conflict");
    return {
      replay: true,
      inserted: prior.insertedCount,
      updated: prior.updatedCount,
      duplicate: prior.duplicateCount,
      invalid: prior.invalidCount,
      errors: prior.errors,
    };
  }
  const activeLease =
    run.status === "running" &&
    run.leaseExpiresAt > now &&
    now.getTime() - run.startedAt.getTime() <= MAX_RUN_MS;
  const lateDelivery =
    (run.status === "running" || run.status === "abandoned") &&
    now.getTime() - run.startedAt.getTime() <= 24 * 60 * 60_000;
  if (!activeLease && !lateDelivery) throw new Error("run_not_active");

  let inserted = 0;
  let duplicate = 0;
  let updated = 0;
  let invalid = 0;
  const errors: Array<{ index: number; code: string }> = [];
  for (const [index, observation] of input.observations.entries()) {
    const result = await ingestObservation(tx, {
      campaignId: run.campaignId,
      runId,
      contractVersion: input.contractVersion,
      observation,
    });
    if (result.kind === "inserted") inserted += 1;
    else if (result.kind === "updated") updated += 1;
    else if (result.kind === "duplicate") duplicate += 1;
    else {
      invalid += 1;
      errors.push({ index, code: result.error ?? "invalid_observation" });
    }
  }
  const batchId = newId("acqbat");
  await tx.insert(acquisitionIngestionBatches).values({
    id: batchId,
    runId,
    sequence: input.sequence,
    idempotencyKey,
    payloadHash,
    insertedCount: inserted,
    updatedCount: updated,
    duplicateCount: duplicate,
    invalidCount: invalid,
    errors: errors.slice(0, 20),
    acknowledgedAt: now,
  });
  await tx.update(acquisitionRunObservationRevisions).set({ batchId })
    .where(and(
      eq(acquisitionRunObservationRevisions.runId, runId),
      isNull(acquisitionRunObservationRevisions.batchId),
    ));
  await tx
    .update(acquisitionRuns)
    .set({
      deliveredCount: run.deliveredCount + input.observations.length,
      insertedCount: run.insertedCount + inserted,
      updatedCount: run.updatedCount + updated,
      duplicateCount: run.duplicateCount + duplicate,
      invalidCount: run.invalidCount + invalid,
      acknowledgedBatchCount: run.acknowledgedBatchCount + 1,
      deliveryState: "delivery_pending",
    })
    .where(eq(acquisitionRuns.id, runId));
  return { replay: false, inserted, updated, duplicate, invalid, errors: errors.slice(0, 20) };
}

export async function completeAcquisitionRun(
  tx: DbOrTx,
  runId: string,
  input: AcquisitionRunCompletion,
  now = new Date(),
): Promise<void> {
  await lockRun(tx, runId);
  const run = (
    await tx.select().from(acquisitionRuns).where(eq(acquisitionRuns.id, runId)).limit(1)
  )[0];
  if (!run) throw new Error("run_not_found");
  assertRunToken(run, input.leaseToken);
  const lateReconciliation = run.status === "abandoned" && now.getTime() - run.startedAt.getTime() <= 24 * 60 * 60_000;
  if (run.status !== "running" && !lateReconciliation) {
    if (run.status === input.status) return;
    throw new Error("completion_conflict");
  }
  if (!lateReconciliation && run.leaseExpiresAt <= now) throw new Error("lease_expired");
  if (!lateReconciliation && now.getTime() - run.startedAt.getTime() > MAX_RUN_MS) throw new Error("run_time_limit");
  const expectedBatchCount = input.expectedBatchCount ?? run.acknowledgedBatchCount;
  if (run.acknowledgedBatchCount < expectedBatchCount) throw new Error("batches_pending");
  const campaign = (
    await tx
      .select()
      .from(acquisitionCampaigns)
      .where(eq(acquisitionCampaigns.id, run.campaignId))
      .limit(1)
  )[0];
  if (!campaign) throw new Error("campaign_not_found");
  const retryMs = input.retryAfterSeconds
    ? input.retryAfterSeconds * 1000
    : DEFAULT_THROTTLE_COOLDOWN_MS;
  const nextRunAt =
    input.status === "throttled"
      ? new Date(now.getTime() + retryMs)
      : input.status === "failed"
        ? new Date(now.getTime() + runBackoffMinutes(campaign.consecutiveFailures) * 60_000)
        : new Date(now.getTime() + campaign.cadenceMinutes * 60_000);
  const failed = input.status === "failed" || input.status === "throttled";
  await tx
    .update(acquisitionRuns)
    .set({
      status: input.status,
      finishedAt: now,
      cooldownUntil: input.status === "throttled" ? nextRunAt : null,
      queryCount: Math.max(run.queryCount, input.progress.queryCount ?? 0),
      fetchedCount: Math.max(run.fetchedCount, input.progress.fetchedCount ?? 0),
      deliveredCount: Math.max(run.deliveredCount, input.progress.deliveredCount ?? 0),
      failedCount: Math.max(run.failedCount, input.progress.failedCount ?? 0),
      expectedBatchCount,
      estimatedRequestCount: Math.max(run.estimatedRequestCount, input.progress.estimatedRequestCount ?? 0),
      actualRequestCount: Math.max(run.actualRequestCount, input.progress.actualRequestCount ?? 0),
      spoolDepth: input.progress.spoolDepth ?? run.spoolDepth,
      oldestSpoolAgeSeconds: input.progress.oldestSpoolAgeSeconds ?? run.oldestSpoolAgeSeconds,
      deliveryState: "terminal",
      reconciledLate: lateReconciliation,
      errorCode: input.errorCode ?? null,
      errorSummary: input.errorSummary?.slice(0, 1_000) ?? null,
    })
    .where(eq(acquisitionRuns.id, runId));
  await tx
    .update(acquisitionCampaigns)
    .set({
      nextRunAt,
      consecutiveFailures: failed ? campaign.consecutiveFailures + 1 : 0,
      updatedAt: now,
    })
    .where(eq(acquisitionCampaigns.id, campaign.id));
  if (input.status === "throttled") {
    await tx.update(acquisitionSourceStates).set({
      healthStatus: "cooldown",
      cooldownUntil: nextRunAt,
      lastError: input.errorSummary ?? input.errorCode ?? "source throttled",
      updatedAt: now,
    }).where(eq(acquisitionSourceStates.sourceType, "linkedin_jobs"));
  }
}
