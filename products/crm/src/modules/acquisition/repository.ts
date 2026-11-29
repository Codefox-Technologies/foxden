import { and, desc, eq, gte, ilike, inArray, lt, sql as dsql } from "drizzle-orm";
import type { AcquisitionSignalPack } from "./sectors";
import type { DbOrTx } from "@/db/client";
import { orderByColumn, resolveSort } from "@/lib/sort";
import {
  acquisitionCampaignProspects,
  acquisitionCampaigns,
  acquisitionProspectCompanies,
  acquisitionProspectEvidence,
  acquisitionProspectEvidenceRevisions,
  acquisitionObservationRevisions,
  acquisitionSourceItems,
  acquisitionScoreEvaluations,
  acquisitionSourcePolicies,
  acquisitionSourceStates,
  acquisitionIdentityClaims,
  acquisitionCampaignRevisions,
  acquisitionRuns,
  acquisitionRunStatus,
  acquisitionSourceObservations,
  brands,
  pipelines,
  users,
} from "@/db/schema";
import type { AcquisitionProspectStatus } from "./validation";

export async function getCampaign(db: DbOrTx, id: string) {
  const rows = await db
    .select()
    .from(acquisitionCampaigns)
    .where(eq(acquisitionCampaigns.id, id))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Prospects per campaign, split by status — the one thing a campaign card could
 * not say. `listCampaigns` already carries a total per campaign as a correlated
 * subquery; a second one per status would be seven subqueries per row, so this
 * is one grouped pass the caller indexes by campaign id.
 */
export async function prospectStatusByCampaign(db: DbOrTx) {
  return db
    .select({
      campaignId: acquisitionCampaignProspects.campaignId,
      status: acquisitionCampaignProspects.status,
      count: dsql<number>`count(*)::int`,
    })
    .from(acquisitionCampaignProspects)
    .groupBy(acquisitionCampaignProspects.campaignId, acquisitionCampaignProspects.status);
}

export async function listCampaigns(db: DbOrTx) {
  return db
    .select({
      campaign: acquisitionCampaigns,
      brandName: brands.name,
      pipelineName: pipelines.name,
      ownerName: users.name,
      lastRunStatus: dsql<string | null>`(
        SELECT status::text FROM acquisition_runs ar
        WHERE ar.campaign_id = ${acquisitionCampaigns.id}
        ORDER BY ar.started_at DESC LIMIT 1
      )`,
      prospectCount: dsql<number>`(
        SELECT count(*)::int FROM acquisition_campaign_prospects cp
        WHERE cp.campaign_id = ${acquisitionCampaigns.id}
      )`,
      // The current revision's packs: what it scores against (PART-01).
      signalPacks: dsql<AcquisitionSignalPack[] | null>`(
        SELECT r.signal_packs FROM acquisition_campaign_revisions r
        WHERE r.id = ${acquisitionCampaigns.currentRevisionId}
      )`,
      // Its sources, for `searchesNoJobPosts`: a job posts source with no pack to search is a campaign that finds nothing.
      sourceConfiguration: dsql<unknown>`(
        SELECT r.source_configuration FROM acquisition_campaign_revisions r
        WHERE r.id = ${acquisitionCampaigns.currentRevisionId}
      )`,
    })
    .from(acquisitionCampaigns)
    .innerJoin(brands, eq(brands.id, acquisitionCampaigns.brandId))
    .innerJoin(pipelines, eq(pipelines.id, acquisitionCampaigns.targetPipelineId))
    .leftJoin(users, eq(users.id, acquisitionCampaigns.defaultOwnerId))
    .orderBy(desc(acquisitionCampaigns.createdAt));
}

export async function getCampaignProspectForScoring(db: DbOrTx, id: string) {
  const rows = await db
    .select({
      match: acquisitionCampaignProspects,
      prospect: acquisitionProspectCompanies,
      campaign: acquisitionCampaigns,
    })
    .from(acquisitionCampaignProspects)
    .innerJoin(
      acquisitionProspectCompanies,
      eq(acquisitionProspectCompanies.id, acquisitionCampaignProspects.prospectCompanyId),
    )
    .innerJoin(acquisitionCampaigns, eq(acquisitionCampaigns.id, acquisitionCampaignProspects.campaignId))
    .where(eq(acquisitionCampaignProspects.id, id))
    .limit(1);
  return rows[0] ?? null;
}

export async function evidenceForCampaignProspect(db: DbOrTx, id: string) {
  return db
    .select({ observation: acquisitionSourceObservations })
    .from(acquisitionProspectEvidence)
    .innerJoin(
      acquisitionSourceObservations,
      eq(acquisitionSourceObservations.id, acquisitionProspectEvidence.observationId),
    )
    .where(eq(acquisitionProspectEvidence.campaignProspectId, id))
    .orderBy(desc(acquisitionSourceObservations.publishedAt));
}

export async function evidenceRevisionsForCampaignProspect(db: DbOrTx, id: string) {
  return db
    .select({ revision: acquisitionObservationRevisions, sourceType: acquisitionSourceItems.sourceType })
    .from(acquisitionProspectEvidenceRevisions)
    .innerJoin(acquisitionObservationRevisions, eq(acquisitionObservationRevisions.id, acquisitionProspectEvidenceRevisions.revisionId))
    .innerJoin(acquisitionSourceItems, eq(acquisitionSourceItems.id, acquisitionObservationRevisions.sourceItemId))
    .where(eq(acquisitionProspectEvidenceRevisions.campaignProspectId, id))
    .orderBy(desc(acquisitionObservationRevisions.sourcePublishedAt));
}

export async function currentCampaignRevision(db: DbOrTx, campaignId: string) {
  const rows = await db.select().from(acquisitionCampaignRevisions)
    .where(eq(acquisitionCampaignRevisions.campaignId, campaignId))
    .orderBy(desc(acquisitionCampaignRevisions.revisionNumber)).limit(1);
  return rows[0] ?? null;
}

export async function identityClaimsForProspect(db: DbOrTx, prospectCompanyId: string) {
  return db.select().from(acquisitionIdentityClaims).where(and(
    eq(acquisitionIdentityClaims.prospectCompanyId, prospectCompanyId),
    eq(acquisitionIdentityClaims.active, true),
  ));
}

export async function countSurfacedOnDay(
  db: DbOrTx,
  campaignId: string,
  start: Date,
  end: Date,
): Promise<number> {
  const rows = await db
    .select({ count: dsql<number>`count(*)::int` })
    .from(acquisitionCampaignProspects)
    .where(
      and(
        eq(acquisitionCampaignProspects.campaignId, campaignId),
        gte(acquisitionCampaignProspects.lastSurfacedAt, start),
        lt(acquisitionCampaignProspects.lastSurfacedAt, end),
      ),
    );
  return rows[0]?.count ?? 0;
}

const PROSPECT_SORTS = ["score", "updated", "status"] as const;
const PROSPECT_SORT_COLUMNS = {
  score: acquisitionCampaignProspects.score,
  updated: acquisitionCampaignProspects.updatedAt,
  status: acquisitionCampaignProspects.status,
} as const;

interface ProspectListFilters {
  campaignId?: string;
  /** One status, or several — the inbox's tiles fold the seven into four groups. */
  status?: AcquisitionProspectStatus | AcquisitionProspectStatus[];
  ownerId?: string;
  /** Free text over the prospect's display name. */
  query?: string;
  sort?: string;
  dir?: string;
  limit?: number;
  offset?: number;
}

export async function listProspects(db: DbOrTx, filters: ProspectListFilters = {}) {
  const conditions = [];
  if (filters.campaignId)
    conditions.push(eq(acquisitionCampaignProspects.campaignId, filters.campaignId));
  const statusCondition = Array.isArray(filters.status)
    ? filters.status.length > 0
      ? inArray(acquisitionCampaignProspects.status, filters.status)
      : null
    : filters.status
      ? eq(acquisitionCampaignProspects.status, filters.status)
      : null;
  if (statusCondition) conditions.push(statusCondition);
  if (filters.ownerId) conditions.push(eq(acquisitionCampaignProspects.ownerId, filters.ownerId));
  if (filters.query)
    conditions.push(ilike(acquisitionProspectCompanies.displayName, `%${filters.query}%`));
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  // The status tiles describe the bucket the reader is filtering WITHIN, so the
  // grouped count drops the status filter it is itself offering — counted under
  // it, every tile but the selected one reads zero, which is the shape that
  // makes a filter strip useless. Same rule as the tasks list's due windows.
  const statusBase = conditions.filter((c) => c !== statusCondition);
  const statusWhere = statusBase.length > 0 ? and(...statusBase) : undefined;
  const sort = resolveSort(PROSPECT_SORTS, filters, { key: "score", dir: "desc" });

  const [rows, countRows, statusRows] = await Promise.all([
    db
      .select({
        match: acquisitionCampaignProspects,
        prospect: acquisitionProspectCompanies,
        campaignName: acquisitionCampaigns.name,
        ownerName: users.name,
        evidenceCount: dsql<number>`(
          SELECT count(*)::int FROM acquisition_prospect_evidence ape
          WHERE ape.campaign_prospect_id = ${acquisitionCampaignProspects.id}
        )`,
      })
      .from(acquisitionCampaignProspects)
      .innerJoin(
        acquisitionProspectCompanies,
        eq(acquisitionProspectCompanies.id, acquisitionCampaignProspects.prospectCompanyId),
      )
      .innerJoin(
        acquisitionCampaigns,
        eq(acquisitionCampaigns.id, acquisitionCampaignProspects.campaignId),
      )
      .leftJoin(users, eq(users.id, acquisitionCampaignProspects.ownerId))
      .where(where)
      // `id` last, so the ordering is total. Score ties are the normal case
      // here — the scorer emits whole numbers out of five weighted components —
      // and OFFSET over a partial order lets a tied row show on two pages or on
      // neither, which on a queue people work through means a prospect nobody
      // ever sees. That holds for every sortable column, so the tiebreak rides
      // inside `orderByColumn` rather than being remembered per call.
      .orderBy(
        orderByColumn(
          PROSPECT_SORT_COLUMNS[sort.key],
          sort.dir,
          acquisitionCampaignProspects.id,
        ),
      )
      .limit(filters.limit ?? 50)
      .offset(filters.offset ?? 0),
    db
      .select({ count: dsql<number>`count(*)::int` })
      .from(acquisitionCampaignProspects)
      // The search term reads a column on the joined table, so the count has to
      // join it too or it counts a different set than it reports on.
      .innerJoin(
        acquisitionProspectCompanies,
        eq(acquisitionProspectCompanies.id, acquisitionCampaignProspects.prospectCompanyId),
      )
      .where(where),
    db
      .select({
        status: acquisitionCampaignProspects.status,
        count: dsql<number>`count(*)::int`,
      })
      .from(acquisitionCampaignProspects)
      // Joined for the same reason the total is: the search term reads a column
      // on the prospect company, so an unjoined count answers for a wider set.
      .innerJoin(
        acquisitionProspectCompanies,
        eq(acquisitionProspectCompanies.id, acquisitionCampaignProspects.prospectCompanyId),
      )
      .where(statusWhere)
      .groupBy(acquisitionCampaignProspects.status),
  ]);
  return {
    rows,
    total: countRows[0]?.count ?? 0,
    byStatus: statusRows,
    sort: sort.key,
    dir: sort.dir,
  };
}

// Read off the enum rather than restated, so a status added to the column
// reaches the filter without anybody remembering this file.
export const ACQUISITION_RUN_STATUSES = acquisitionRunStatus.enumValues;
type AcquisitionRunStatus = (typeof ACQUISITION_RUN_STATUSES)[number];

interface RunListFilters {
  campaignId?: string;
  status?: AcquisitionRunStatus;
  limit?: number;
  offset?: number;
}

function runConditions(filters: RunListFilters) {
  const conditions = [];
  if (filters.campaignId) conditions.push(eq(acquisitionRuns.campaignId, filters.campaignId));
  if (filters.status) conditions.push(eq(acquisitionRuns.status, filters.status));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

/**
 * A page of runs, with the campaign each one belongs to.
 *
 * It used to fetch fifty and hand them all back for the page to `slice(0, 20)`,
 * which meant thirty rows crossed the wire to be discarded and run 21 was
 * unreachable by any means. It pages and it counts, like every other list here.
 */
export async function listRecentRuns(db: DbOrTx, filters: RunListFilters = {}) {
  const where = runConditions(filters);
  const [rows, countRows] = await Promise.all([
    db
      .select({ run: acquisitionRuns, campaignName: acquisitionCampaigns.name })
      .from(acquisitionRuns)
      .innerJoin(acquisitionCampaigns, eq(acquisitionCampaigns.id, acquisitionRuns.campaignId))
      .where(where)
      // `id` last for the same reason the prospect list needs it: two runs of
      // two campaigns can start in the same millisecond.
      .orderBy(desc(acquisitionRuns.startedAt), desc(acquisitionRuns.id))
      .limit(filters.limit ?? 20)
      .offset(filters.offset ?? 0),
    db.select({ count: dsql<number>`count(*)::int` }).from(acquisitionRuns).where(where),
  ]);
  return { rows, total: countRows[0]?.count ?? 0 };
}

interface RunSummary {
  runs: number;
  inserted: number;
  updated: number;
  duplicate: number;
  invalid: number;
  succeeded: number;
  failed: number;
  requests: number;
  estimatedRequests: number;
  /** Prospects collected per run, oldest first — the shape of the tile's number. */
  trend: number[];
}

/**
 * What the filtered set of runs actually produced.
 *
 * Over the whole filtered set rather than over the page, because a tile that
 * silently means "this page" is the class of dishonest count the pagers here
 * were fixed for. The trend is the most recent runs only, and the caller says
 * how many it is drawing.
 */
export async function runSummary(
  db: DbOrTx,
  filters: RunListFilters = {},
  trendSize = 24,
): Promise<RunSummary> {
  const where = runConditions(filters);
  const [totalsRows, trendRows] = await Promise.all([
    db
      .select({
        runs: dsql<number>`count(*)::int`,
        inserted: dsql<number>`coalesce(sum(${acquisitionRuns.insertedCount}), 0)::int`,
        updated: dsql<number>`coalesce(sum(${acquisitionRuns.updatedCount}), 0)::int`,
        duplicate: dsql<number>`coalesce(sum(${acquisitionRuns.duplicateCount}), 0)::int`,
        invalid: dsql<number>`coalesce(sum(${acquisitionRuns.invalidCount}), 0)::int`,
        succeeded: dsql<number>`count(*) filter (where ${acquisitionRuns.status} = 'succeeded')::int`,
        failed: dsql<number>`count(*) filter (where ${acquisitionRuns.status} in ('failed', 'abandoned'))::int`,
        requests: dsql<number>`coalesce(sum(${acquisitionRuns.actualRequestCount}), 0)::int`,
        estimatedRequests: dsql<number>`coalesce(sum(${acquisitionRuns.estimatedRequestCount}), 0)::int`,
      })
      .from(acquisitionRuns)
      .where(where),
    db
      .select({ inserted: acquisitionRuns.insertedCount })
      .from(acquisitionRuns)
      .where(where)
      .orderBy(desc(acquisitionRuns.startedAt), desc(acquisitionRuns.id))
      .limit(trendSize),
  ]);
  const totals = totalsRows[0];
  return {
    runs: totals?.runs ?? 0,
    inserted: totals?.inserted ?? 0,
    updated: totals?.updated ?? 0,
    duplicate: totals?.duplicate ?? 0,
    invalid: totals?.invalid ?? 0,
    succeeded: totals?.succeeded ?? 0,
    failed: totals?.failed ?? 0,
    requests: totals?.requests ?? 0,
    estimatedRequests: totals?.estimatedRequests ?? 0,
    // Newest first out of the query, because that is the half the index serves
    // cheaply; a spark reads left to right in time.
    trend: trendRows.map((r) => r.inserted).reverse(),
  };
}

export async function listSourceHealth(db: DbOrTx) {
  return db.select({ policy: acquisitionSourcePolicies, state: acquisitionSourceStates })
    .from(acquisitionSourcePolicies)
    .innerJoin(acquisitionSourceStates, eq(acquisitionSourceStates.sourceType, acquisitionSourcePolicies.sourceType))
    .orderBy(acquisitionSourcePolicies.displayName);
}

export async function getProspectDetail(db: DbOrTx, id: string) {
  const context = await getCampaignProspectForScoring(db, id);
  if (!context) return null;
  // Two reads used to ride along here that the only caller never touched: the
  // raw observations (it renders `evidenceRevisions`, the provenance-carrying
  // form) and the campaign's current revision. Both functions stay — the
  // scoring service calls them — but this page paid for them on every load.
  const [evidenceRevisions, identityClaims, scoreEvaluation] = await Promise.all([
    evidenceRevisionsForCampaignProspect(db, id),
    identityClaimsForProspect(db, context.prospect.id),
    db.select().from(acquisitionScoreEvaluations)
      .where(eq(acquisitionScoreEvaluations.campaignProspectId, id))
      .orderBy(desc(acquisitionScoreEvaluations.evaluatedAt)).limit(1),
  ]);
  return {
    ...context,
    evidenceRevisions,
    identityClaims,
    scoreEvaluation: scoreEvaluation[0] ?? null,
  };
}
