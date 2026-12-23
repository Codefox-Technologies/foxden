import { lt, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { acquisitionRuns } from "@/db/schema";

/*
 * The stored prospects are people's and companies' data held on a promise of a retention period, so this
 * purge outlives the prospecting screens. Nothing writes these tables any more.
 */

/**
 * A different clock from a source's `retention_days`: this one follows a person's "not a fit", not how
 * long we may hold what a source gave us.
 */
const REJECTED_EVIDENCE_DAYS = 90;

const RUN_LOG_DAYS = 180;

/** Source observations are pruned at their own source's `retention_days` (`acquisition_source_policies`). */
export async function cleanupAcquisitionData(tx: DbOrTx, now = new Date()): Promise<void> {
  const rejectedBefore = new Date(now.getTime() - REJECTED_EVIDENCE_DAYS * 24 * 60 * 60_000);
  const runsBefore = new Date(now.getTime() - RUN_LOG_DAYS * 24 * 60 * 60_000);
  await tx.execute(dsql`
    DELETE FROM acquisition_prospect_evidence e
    USING acquisition_campaign_prospects p
    WHERE e.campaign_prospect_id = p.id
      AND p.status IN ('rejected', 'dismissed', 'archived')
      AND p.updated_at < ${rejectedBefore.toISOString()}::timestamptz
  `);
  await tx
    .delete(acquisitionRuns)
    .where(lt(acquisitionRuns.finishedAt, runsBefore));
  // Each observation against its own source's policy. A source with no policy
  // row falls back to the table's own default rather than being kept forever —
  // an unknown retention is not a licence to hold data indefinitely.
  //
  // `o.source_type` is the `acquisition_source_type` ENUM (0002); the policy's
  // is TEXT (0008). Postgres has no `text = enum` operator, so without the cast
  // both deletes raise 42883 — and did, every night from the day this started
  // reading `retention_days` until the cast went in. Nothing was being pruned.
  await tx.execute(dsql`
    DELETE FROM acquisition_source_observations o
    USING acquisition_source_policies p
    WHERE p.source_type = o.source_type::text
      AND o.last_seen_at < ${now.toISOString()}::timestamptz - make_interval(days => p.retention_days)
      AND NOT EXISTS (
        SELECT 1 FROM acquisition_prospect_evidence e WHERE e.observation_id = o.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM acquisition_run_observations ro WHERE ro.observation_id = o.id
      )
  `);
  await tx.execute(dsql`
    DELETE FROM acquisition_source_observations o
    WHERE NOT EXISTS (
        SELECT 1 FROM acquisition_source_policies p WHERE p.source_type = o.source_type::text
      )
      AND o.last_seen_at < ${now.toISOString()}::timestamptz - make_interval(days => 180)
      AND NOT EXISTS (
        SELECT 1 FROM acquisition_prospect_evidence e WHERE e.observation_id = o.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM acquisition_run_observations ro WHERE ro.observation_id = o.id
      )
  `);
}
