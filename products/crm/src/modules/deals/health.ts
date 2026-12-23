import { sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { enqueueJob } from "@/modules/jobs/service";
import { getSettings } from "@/modules/settings/registry";

/**
 * Nightly, for every open deal. Only activity that has already happened counts (`occurred_at <= now()`, as
 * `lastContactedAtExpr` in `modules/leads/repository.ts`): the Arctic webhook can file a future meeting on
 * a deal, which would read as work done and stop `deal_idle`. warmth_score = round(RECENCY *
 * exp(-idle_days / FADE_DAYS) + FREQUENCY * min(activity_count_30d / TOUCHES, 1)), by `deal_warmth_score`.
 * Fires `deal_idle` for every open deal each night (rules match the exact day count, so each triggers
 * once) and `deal_warmth_dropped` on crossing below the cold edge.
 */
export async function runDealHealth(tx: DbOrTx, today: string): Promise<number> {
  // The crossing into cold, at the team's cold edge (`deal_warmth_bands`).
  const settings = await getSettings(tx);
  const WARMTH_DROP_THRESHOLD = settings.dealWarmthBands.cold;
  const w = settings.dealWarmthScore;
  const rows = await tx.execute(dsql`
    WITH stats AS (
      SELECT
        d.id,
        d.warmth_score AS prev_warmth,
        d.contact_id,
        d.owner_id,
        p.slug AS pipeline_slug,
        ps.slug AS stage_slug,
        COALESCE(MAX(a.occurred_at), d.created_at) AS last_activity_at,
        GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(MAX(a.occurred_at), d.created_at))) / 86400))::int AS idle_days,
        COUNT(a.id) FILTER (WHERE a.occurred_at > now() - interval '30 days')::int AS count_30d
      FROM deals d
      JOIN pipelines p ON p.id = d.pipeline_id
      JOIN pipeline_stages ps ON ps.id = d.stage_id
      -- In the JOIN, not a WHERE: a deal whose ONLY activity is in the future
      -- must still be scored, falling back to created_at like a deal with no
      -- activity at all. A WHERE would drop the row from the CTE entirely and
      -- leave its stale numbers in place. Bounding here also covers count_30d
      -- below, which would otherwise count meetings that have not happened.
      LEFT JOIN activities a ON a.deal_id = d.id AND a.occurred_at <= now()
      WHERE d.status = 'open'
      GROUP BY d.id, d.warmth_score, d.contact_id, d.owner_id, p.slug, ps.slug
    )
    -- No updated_at: a night's scoring is not a change to the deal. Migration 0226's trigger leaves these three
    -- columns out, and a stamp set here would stand, moving every open deal on the "updated" sort and past
    -- a reader's changed-since cursor every night.
    UPDATE deals d SET
      last_activity_at = s.last_activity_at,
      idle_days = s.idle_days,
      warmth_score = LEAST(100, GREATEST(0,
        ROUND(${w.recency}::int * EXP(-s.idle_days / ${w.fadeDays}::numeric) + ${w.frequency}::int * LEAST(s.count_30d / ${w.touches}::numeric, 1))
      ))::int
    FROM stats s
    WHERE d.id = s.id
    RETURNING d.id, d.contact_id, d.owner_id, d.idle_days, d.warmth_score,
              s.prev_warmth, s.pipeline_slug, s.stage_slug
  `);

  const updated = rows as unknown as Array<{
    id: string;
    contact_id: string;
    owner_id: string | null;
    idle_days: number;
    warmth_score: number;
    prev_warmth: number;
    pipeline_slug: string;
    stage_slug: string;
  }>;

  for (const deal of updated) {
    if (deal.idle_days > 0) {
      await enqueueJob(
        tx,
        "automation.evaluate",
        {
          trigger: "deal_idle",
          dealId: deal.id,
          contactId: deal.contact_id,
          ownerId: deal.owner_id,
          pipelineSlug: deal.pipeline_slug,
          stageSlug: deal.stage_slug,
          idleDays: deal.idle_days,
        },
        { idempotencyKey: `deal-idle:${deal.id}:${today}` },
      );
    }
    if (
      deal.warmth_score < WARMTH_DROP_THRESHOLD &&
      deal.prev_warmth >= WARMTH_DROP_THRESHOLD
    ) {
      await enqueueJob(
        tx,
        "automation.evaluate",
        {
          trigger: "deal_warmth_dropped",
          dealId: deal.id,
          contactId: deal.contact_id,
          ownerId: deal.owner_id,
          pipelineSlug: deal.pipeline_slug,
          stageSlug: deal.stage_slug,
          warmthScore: deal.warmth_score,
        },
        { idempotencyKey: `warmth-drop:${deal.id}:${today}` },
      );
    }
  }
  return updated.length;
}
