import { and, eq, gte, isNull, lt, lte, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import {
  acquisitionCampaignProspects,
  acquisitionCampaigns,
  acquisitionHealthAlerts,
  acquisitionRuns,
  acquisitionSourceStates,
} from "@/db/schema";
import { notifyUsers } from "@/modules/notifications/service";
import { abandonStaleRuns } from "./runs";
import { recomputeCampaignProspect } from "./service";
import { newId } from "@/common/ids";

export async function scanAcquisitionHealth(tx: DbOrTx, now = new Date()): Promise<number> {
  let alerts = await abandonStaleRuns(tx, now);
  const staleScores = await tx.select({ id: acquisitionCampaignProspects.id })
    .from(acquisitionCampaignProspects)
    .where(and(
      dsql`${acquisitionCampaignProspects.status} IN ('queued', 'action_ready', 'needs_review')`,
      lte(acquisitionCampaignProspects.scoreExpiresAt, now),
    ));
  for (const prospect of staleScores) {
    await recomputeCampaignProspect(tx, prospect.id, now);
  }
  const campaigns = await tx
    .select()
    .from(acquisitionCampaigns)
    .where(
      and(
        eq(acquisitionCampaigns.enabled, true),
        isNull(acquisitionCampaigns.archivedAt),
        gte(acquisitionCampaigns.consecutiveFailures, 3),
      ),
    );
  for (const campaign of campaigns) {
    const alertKey = `campaign:${campaign.id}:failures:3`;
    const inserted = await tx.insert(acquisitionHealthAlerts).values({
      id: newId("acqalert"),
      alertKey,
      campaignId: campaign.id,
      threshold: 3,
    }).onConflictDoNothing().returning({ id: acquisitionHealthAlerts.id });
    if (inserted.length === 0) continue;
    await notifyUsers(tx, "admins", {
      title: "Acquisition campaign needs attention",
      body: `${campaign.name} has failed three consecutive times.`,
      // The campaigns list, not a per-campaign page: no such route exists, and the
      // card here is the only place the failing run status is shown.
      kind: "attention",
      url: "/acquisition/campaigns",
    });
    alerts += 1;
  }
  await tx.update(acquisitionHealthAlerts).set({ resolvedAt: now })
    .where(and(
      isNull(acquisitionHealthAlerts.resolvedAt),
      dsql`${acquisitionHealthAlerts.campaignId} IN (
        SELECT id FROM acquisition_campaigns WHERE consecutive_failures < 3
      )`,
    ));
  await tx.update(acquisitionSourceStates).set({
    healthStatus: "healthy",
    cooldownUntil: null,
    lastError: null,
    updatedAt: now,
  }).where(and(
    eq(acquisitionSourceStates.healthStatus, "cooldown"),
    lte(acquisitionSourceStates.cooldownUntil, now),
  ));
  return alerts;
}

/**
 * How long a rejected prospect's evidence is kept.
 *
 * A different clock from a source's `retention_days` and deliberately so: this
 * one is about a decision a person made in the CRM ("not a fit"), not about how
 * long we may hold what a source gave us. Kept as a constant because there is
 * no per-anything column for it and inventing one to look configurable would be
 * the bloat Dorian warned about.
 */
const REJECTED_EVIDENCE_DAYS = 90;

/** How long a run's operational record is kept. Our log, not the source's data. */
const RUN_LOG_DAYS = 180;

/**
 * Prune what this instance is no longer allowed, or no longer needs, to hold.
 *
 * Source observations are pruned at **their own source's `retention_days`**,
 * which is the column `acquisition_source_policies` has carried since the table
 * shipped and which the campaigns page renders on every source card as
 * "180d retention". Until now nothing read it: the sweep used a flat 90 days
 * for observations regardless, so a source card promising 30-day retention held
 * data for ninety, and one set to 365 lost it at ninety. A compliance number
 * displayed to an operator and ignored by the code is worse than no number.
 */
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
