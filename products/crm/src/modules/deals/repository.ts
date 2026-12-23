import type { CustomListQuery } from "@/modules/custom-fields/lists";
import { and, desc, eq, ilike, or, sql as dsql, type SQL } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import {
  brands,
  companies,
  contacts,
  contactSource,
  deals,
  pipelineStages,
  pipelines,
  users,
} from "@/db/schema";
import { isTestDeal } from "@/modules/test-records/service";
import { getSettings, type Settings } from "@/modules/settings/registry";
import { partnerSharesSql } from "@/modules/partners/commission";
import { contactNameLike } from "@/modules/search/name";

export interface BoardFilters {
  pipelineSlug?: string;
  ownerId?: string;
  source?: string;
  query?: string;
  status?: "open" | "won" | "lost";
  stageSlug?: string;
  includeClosed?: boolean;
  partnerId?: string;
  /** Partner-introduced deals whose percentage is not confirmed. */
  unconfirmedReferral?: boolean;
  /** Lost, with a win-back date that has come or comes within `winback_due_days`. */
  winbackDue?: boolean;
  /** Defaults to `BOARD_DEAL_LIMIT`. The CSV export raises it. */
  limit?: number;
  /** The MCP `list_deals` pages with this; the board never does. */
  offset?: number;
  /** `list_deals`' date range (`calendar/service.ts`). */
  within?: SQL;
  /** Custom field filters (`custom-fields/lists.ts`). */
  custom?: CustomListQuery;
}

/**
 * The board groups, totals and drags every row in the browser, so it caps rather than pages, and the deals
 * page must say so when it hits this, or its header counts a slice as the whole.
 */
export const BOARD_DEAL_LIMIT = 1000;

export interface BoardDeal {
  id: string;
  title: string;
  valueCentimes: bigint | null;
  currency: string;
  status: "open" | "won" | "lost";
  stageId: string;
  stageName: string;
  stageSlug: string;
  stagePosition: number;
  stageIsWon: boolean;
  stageIsLost: boolean;
  stageEnteredAt: Date;
  pipelineId: string;
  pipelineName: string;
  pipelineSlug: string;
  brandId: string;
  brandName: string;
  contactId: string;
  contactName: string;
  contactLanguage: string;
  contactSource: string;
  contactEmail: string | null;
  contactPhone: string | null;
  companyId: string | null;
  companyName: string | null;
  ownerId: string | null;
  ownerName: string | null;
  idleDays: number;
  warmthScore: number;
  lastActivityAt: Date | null;
  expectedClose: string | null;
  agreedStartAt: Date | null;
  renewsOn: string | null;
  wonAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  lostReason: string | null;
  suggestedWinbackDate: string | null;
  lostAt: Date | null;
  /** Its own flag or its company's: badged here, left out of every number. */
  testRecord: boolean;
  /** By key. */
  customFields: Record<string, unknown>;
}

function boardWhere(filters: BoardFilters, { closedOnBoardDays: closedDays, winbackDueDays }: Pick<Settings, "closedOnBoardDays" | "winbackDueDays">) {
  const conditions = [];
  if (filters.pipelineSlug) conditions.push(eq(pipelines.slug, filters.pipelineSlug));
  if (filters.ownerId) conditions.push(eq(deals.ownerId, filters.ownerId));
  // The contact's channel is an enum: a value that is not a member is no filter, or Postgres refuses the
  // query.
  if (filters.source && (contactSource.enumValues as readonly string[]).includes(filters.source))
    conditions.push(eq(contacts.source, filters.source as never));
  if (filters.stageSlug) conditions.push(eq(pipelineStages.slug, filters.stageSlug));
  if (filters.partnerId) conditions.push(eq(deals.partnerId, filters.partnerId));
  if (filters.unconfirmedReferral) {
    // A partner paid a fixed amount per won deal has no percentage to agree.
    conditions.push(dsql`${deals.partnerId} IS NOT NULL AND ${deals.partnerPctConfirmedAt} IS NULL AND ${partnerSharesSql(deals.partnerId)}`);
  }
  if (filters.winbackDue) {
    conditions.push(eq(deals.status, "lost"), dsql`${deals.suggestedWinbackDate} <= ${businessDateString()}::date + ${winbackDueDays}::int`);
  } else if (filters.status) {
    // An explicit status shows the full history, not just the recent closures.
    conditions.push(eq(deals.status, filters.status));
  } else if (!filters.includeClosed && !filters.unconfirmedReferral) {
    // Only recent closures (`closed_on_board_days`). Not for the referrals to agree: a won one waits for its
    // split however old it is.
    conditions.push(
      or(
        eq(deals.status, "open"),
        dsql`${deals.updatedAt} > now() - make_interval(days => ${closedDays}::int)`,
      ),
    );
  }
  if (filters.query) {
    const q = `%${filters.query.trim()}%`;
    conditions.push(
      or(
        ilike(deals.title, q),
        contactNameLike(q),
        ilike(companies.name, q),
      ),
    );
  }
  if (filters.within) conditions.push(filters.within);
  conditions.push(...(filters.custom?.where ?? []));
  return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listBoardDeals(
  db: DbOrTx,
  filters: BoardFilters = {},
): Promise<BoardDeal[]> {
  const settings = await getSettings(db);
  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      status: deals.status,
      stageId: deals.stageId,
      stageName: pipelineStages.name,
      stageSlug: pipelineStages.slug,
      stagePosition: pipelineStages.position,
      stageIsWon: pipelineStages.isWon,
      stageIsLost: pipelineStages.isLost,
      stageEnteredAt: deals.stageEnteredAt,
      pipelineId: pipelines.id,
      pipelineName: pipelines.name,
      pipelineSlug: pipelines.slug,
      brandId: brands.id,
      brandName: brands.name,
      contactId: contacts.id,
      contactFirstName: contacts.firstName,
      contactLastName: contacts.lastName,
      contactLanguage: contacts.preferredLanguage,
      contactSource: contacts.source,
      contactEmail: contacts.email,
      contactPhone: contacts.phone,
      companyId: deals.companyId,
      companyName: companies.name,
      ownerId: deals.ownerId,
      ownerName: users.name,
      idleDays: deals.idleDays,
      warmthScore: deals.warmthScore,
      lastActivityAt: deals.lastActivityAt,
      expectedClose: deals.expectedClose,
      agreedStartAt: deals.agreedStartAt,
      renewsOn: deals.renewsOn,
      wonAt: deals.wonAt,
      createdAt: deals.createdAt,
      updatedAt: deals.updatedAt,
      lostReason: deals.lostReason,
      suggestedWinbackDate: deals.suggestedWinbackDate,
      lostAt: deals.lostAt,
      testRecord: dsql<boolean>`${isTestDeal(deals.id)}`,
      customFields: deals.customFields,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(boardWhere(filters, settings))
    // id last so a page boundary is stable when two deals entered a stage together.
    .orderBy(desc(deals.stageEnteredAt), desc(deals.id))
    .limit(filters.limit ?? BOARD_DEAL_LIMIT)
    .offset(filters.offset ?? 0);

  return rows.map((r) => ({
    ...r,
    contactName: `${r.contactFirstName} ${r.contactLastName}`.trim(),
  }));
}

/** With no cap: what a page is a page of. */
export async function countBoardDeals(db: DbOrTx, filters: BoardFilters = {}): Promise<number> {
  const settings = await getSettings(db);
  const [row] = await db
    .select({ n: dsql<number>`count(*)::int` })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .where(boardWhere(filters, settings));
  return Number(row?.n ?? 0);
}

interface DealDetail {
  deal: typeof deals.$inferSelect;
  contact: typeof contacts.$inferSelect;
  company: typeof companies.$inferSelect | null;
  stage: typeof pipelineStages.$inferSelect;
  pipeline: typeof pipelines.$inferSelect;
  brand: typeof brands.$inferSelect;
  owner: { id: string; name: string } | null;
  testRecord: boolean;
}

export async function getDealDetail(db: DbOrTx, id: string): Promise<DealDetail | null> {
  const rows = await db
    .select({
      deal: deals,
      contact: contacts,
      company: companies,
      stage: pipelineStages,
      pipeline: pipelines,
      brand: brands,
      ownerId: users.id,
      ownerName: users.name,
      testRecord: dsql<boolean>`${isTestDeal(deals.id)}`,
    })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .innerJoin(brands, eq(brands.id, pipelines.brandId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(eq(deals.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    deal: row.deal,
    contact: row.contact,
    company: row.company,
    stage: row.stage,
    pipeline: row.pipeline,
    brand: row.brand,
    owner: row.ownerId ? { id: row.ownerId, name: row.ownerName ?? "" } : null,
    testRecord: row.testRecord,
  };
}
