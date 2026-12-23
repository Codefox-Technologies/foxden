import { and, desc, eq, isNotNull, notExists, sql } from "drizzle-orm";
import { businessDateString } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import {
  companies,
  contacts,
  deals,
  leads,
  partners,
  pipelineStages,
  users,
} from "@/db/schema";
import { isTestDeal, isTestLead } from "@/modules/test-records/service";
import {
  hasRung,
  ON_HOLD,
  REFERRAL_PHASES,
  isOpen,
  ownStageName,
  referralPhase,
  referralStage,
  type LadderRung,
  type ReferralPhase,
  type ReferralStage,
} from "./ladder";

/**
 * Every function takes `partnerId` first, and it comes from the session, never from the request. An id in
 * the URL is only ever a second predicate, so someone else's referral returns null and the route answers
 * 404, not 403, which would confirm it exists. Only `leads`, `contacts`, `companies`, `deals` and
 * `partner_payouts` may be read here. Never spread a row: the mappers name every field, so a new column is
 * not published by accident. No MCP tool for this module; see `./auth.ts`.
 */

/** Every field is deliberate: a partner sees all of it. */
export interface PortalReferral {
  /** The lead id where a lead exists, else the deal id. Stable across conversion. */
  id: string;
  /** The partner's own deal, once there is one. Each read that takes it scopes to the partner again. */
  dealId: string | null;
  companyName: string | null;
  personName: string;
  stage: ReferralStage;
  /**
   * Only where the portal has no word of its own for the stage, and always null once the referral has ended:
   * a lost stage's name can carry the reason, and a won stage's can promise a commission.
   */
  stageName: string | null;
  open: boolean;
  daysInStage: number | null;
  /** A name, never an address. */
  ownerName: string | null;
  expectedDecisionOn: string | null;
  /** The date, never the reason. */
  endedOn: string | null;
  introducedOn: string;
  /**
   * Only the rungs Fennec has a date for: the screen marks the others as reached with no date, never a
   * guessed one.
   */
  reachedOn: Partial<Record<LadderRung, string>>;
}

/** Read-only. */
interface PortalPartnerTerms {
  partnerId: string;
  name: string;
  status: string;
  /** Shown as written, never parsed. */
  partnershipNature: string | null;
  /** The partnership's recorded start date, else the day they were added. Never blank. */
  since: string | Date;
  agreementSigned: boolean;
  agreementSignedAt: string | null;
  /** null when no file was uploaded. The name only: where it is stored stays on our side. */
  agreementFileName: string | null;
}

type ReferralRow = {
  leadId: string | null;
  dealId: string | null;
  leadStatus: string | null;
  dealStageSlug: string | null;
  dealStageRole: string | null;
  dealStageShowsOwnName: boolean | null;
  dealStageName: string | null;
  dealStagePosition: number | null;
  dealPipelineId: string | null;
  dealStageIsWon: boolean | null;
  dealStageIsLost: boolean | null;
  companyName: string | null;
  firstName: string;
  lastName: string;
  ownerName: string | null;
  expectedClose: string | null;
  stageEnteredAt: Date | null;
  leadUpdatedAt: Date | null;
  disqualifiedAt: Date | null;
  lostAt: Date | null;
  createdAt: Date;
  discoveryCompletedAt: Date | null;
  qualifiedAt: Date | null;
  wonAt: Date | null;
};

function days(from: Date | null | undefined): number | null {
  if (!from) return null;
  return Math.max(0, Math.floor((Date.now() - from.getTime()) / 86_400_000));
}

/** The business zone's calendar date, not `toISOString().slice(0,10)`, which is the UTC day. */
function isoDate(value: Date | null | undefined): string | null {
  return value ? businessDateString(value) : null;
}

/** The one place a raw row becomes a partner-facing object. Every field is named; nothing is spread. */
function toPortalReferral(
  row: ReferralRow,
  /** Used only when the deal's own stage has no rung. */
  seeded: readonly { role: string | null; position: number }[] = [],
): PortalReferral {
  const stage = referralStage({
    leadStatus: row.leadStatus as never,
    dealStageSlug: row.dealStageSlug,
    dealStageFlags: { role: row.dealStageRole, isWon: row.dealStageIsWon, isLost: row.dealStageIsLost },
    dealStagePlace:
      row.dealStagePosition === null ? undefined : { position: row.dealStagePosition, pipeline: seeded },
  });
  const open = isOpen(stage);
  return {
    id: row.leadId ?? row.dealId ?? "",
    dealId: row.dealId,
    companyName: row.companyName,
    personName: `${row.firstName} ${row.lastName}`.trim(),
    stage,
    // Open referrals only: a lost stage's name can carry the reason and a won stage's can promise the payment
    // (ladder.ts).
    stageName: open
      ? ownStageName({ role: row.dealStageRole, showsOwnName: row.dealStageShowsOwnName, name: row.dealStageName })
      : null,
    open,
    // A converted referral's clock is its deal's stage; before that, the lead's own last movement.
    daysInStage: days(row.dealId ? row.stageEnteredAt : row.leadUpdatedAt),
    ownerName: row.ownerName,
    // Only while it is live: a forecast on a finished referral is a false promise.
    expectedDecisionOn: open ? row.expectedClose : null,
    endedOn: open ? null : isoDate(row.lostAt ?? row.disqualifiedAt),
    introducedOn: isoDate(row.createdAt)!,
    reachedOn: milestones(row),
  };
}

/**
 * Rungs with no recorded moment are left out rather than approximated from `updated_at`, which moves for
 * other reasons.
 */
function milestones(row: ReferralRow): Partial<Record<LadderRung, string>> {
  const reached: Partial<Record<LadderRung, string>> = {};
  const put = (rung: LadderRung, value: Date | null) => {
    const iso = isoDate(value);
    if (iso) reached[rung] = iso;
  };
  put("received", row.createdAt);
  put("discovery_held", row.discoveryCompletedAt);
  // A deal-only referral was never a lead, so its qualification is the moment the deal was created.
  put("qualified", row.qualifiedAt ?? (row.leadId ? null : row.createdAt));
  put("won", row.wonAt);
  return reached;
}

const referralSelection = {
  leadId: leads.id,
  dealId: deals.id,
  leadStatus: leads.status,
  dealStageSlug: pipelineStages.slug,
  dealStageRole: pipelineStages.role,
  dealStageShowsOwnName: pipelineStages.showsOwnName,
  // So a stage the ladder does not know is placed rather than read as Qualified.
  dealStageName: pipelineStages.name,
  dealStagePosition: pipelineStages.position,
  dealPipelineId: pipelineStages.pipelineId,
  // So a stage the ladder does not know still ends correctly.
  dealStageIsWon: pipelineStages.isWon,
  dealStageIsLost: pipelineStages.isLost,
  companyName: companies.name,
  firstName: contacts.firstName,
  lastName: contacts.lastName,
  ownerName: users.name,
  expectedClose: deals.expectedClose,
  stageEnteredAt: deals.stageEnteredAt,
  leadUpdatedAt: leads.updatedAt,
  disqualifiedAt: leads.disqualifiedAt,
  lostAt: deals.lostAt,
  createdAt: leads.createdAt,
  discoveryCompletedAt: leads.discoveryCompletedAt,
  qualifiedAt: leads.qualifiedAt,
  wonAt: deals.wonAt,
};

/** `stalled` is a subset of `open`. */
export type PortalReferralView = "open" | "won" | "not_proceeding" | "stalled";

/**
 * No movement in `stalledDays` (`portal_stalled_days`). The one rule for the overview's count and the
 * list's mark.
 */
export function isStalled(r: PortalReferral, stalledDays: number): boolean {
  // On hold is parked on purpose, so it is never stalled.
  return r.open && r.stage !== ON_HOLD && (r.daysInStage ?? 0) >= stalledDays;
}

function matchesView(r: PortalReferral, view: PortalReferralView, stalledDays: number): boolean {
  // "won" and "not proceeding" are both closed, but a partner's wins are not filed with their dead ends.
  if (view === "open") return r.open;
  if (view === "stalled") return isStalled(r, stalledDays);
  return r.stage === view;
}

/**
 * A lead, or a deal that never was one, each half scoped to the partner on its own; test records are left
 * out. The deal is joined onto a lead only when it also carries this partner's id: one re-attributed to
 * someone else is not theirs to see, and the referral falls back to the last rung we can state
 * (`referralStage`).
 */
export async function listReferrals(
  db: DbOrTx,
  partnerId: string,
  filters: { view?: PortalReferralView } = {},
): Promise<PortalReferral[]> {
  const fromLeads = await db
    .select(referralSelection)
    .from(leads)
    .leftJoin(deals, and(eq(deals.id, leads.qualifiedDealId), eq(deals.partnerId, partnerId)))
    .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .leftJoin(companies, eq(companies.id, leads.companyId))
    .innerJoin(contacts, eq(contacts.id, leads.contactId))
    .leftJoin(users, eq(users.id, leads.ownerId))
    .where(and(eq(leads.partnerId, partnerId), sql`NOT ${isTestLead(leads.id)}`))
    .orderBy(desc(leads.createdAt));

  const fromDeals = await db
    .select({
      ...referralSelection,
      leadId: sql<string | null>`null`,
      leadStatus: sql<string | null>`null`,
      leadUpdatedAt: sql<Date | null>`null`,
      disqualifiedAt: sql<Date | null>`null`,
      discoveryCompletedAt: sql<Date | null>`null`,
      qualifiedAt: sql<Date | null>`null`,
      createdAt: deals.createdAt,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .leftJoin(users, eq(users.id, deals.ownerId))
    .where(
      and(
        eq(deals.partnerId, partnerId),
        sql`NOT ${isTestDeal(deals.id)}`,
        // Not already listed as one of this partner's leads.
        notExists(
          db
            .select({ one: sql`1` })
            .from(leads)
            .where(and(eq(leads.qualifiedDealId, deals.id), eq(leads.partnerId, partnerId))),
        ),
      ),
    )
    .orderBy(desc(deals.createdAt));

  const rows = [...fromLeads, ...fromDeals] as ReferralRow[];
  // Read only when a deal sits in a stage whose role has no rung, which `stageRung` places by position. None
  // of it reaches the partner.
  const seeded = rows.some((r) => r.dealStageSlug && !hasRung({ role: r.dealStageRole, isWon: r.dealStageIsWon, isLost: r.dealStageIsLost }))
    ? await db
        .select({
          pipelineId: pipelineStages.pipelineId,
          role: pipelineStages.role,
          position: pipelineStages.position,
        })
        .from(pipelineStages)
        .where(isNotNull(pipelineStages.role))
    : [];

  const all = rows
    .map((row) => toPortalReferral(row, seeded.filter((s) => s.pipelineId === row.dealPipelineId)))
    .sort((a, b) => b.introducedOn.localeCompare(a.introducedOn));

  const view = filters.view;
  const stalledDays = view === "stalled" ? (await getSettings(db)).portalStalledDays : 0;
  return view ? all.filter((r) => matchesView(r, view, stalledDays)) : all;
}

interface PortalReferralQuery {
  view?: PortalReferralView;
  q?: string;
  owner?: string;
  stage?: ReferralStage;
  /** One of the four steps (`ladder.ts`). */
  phase?: ReferralPhase;
  sort?: "introduced" | "days";
  dir?: "asc" | "desc";
  /** 1-indexed, like every other list in the product. */
  page?: number;
  pageSize?: number;
}

interface PortalReferralPage {
  rows: PortalReferral[];
  total: number;
  /** Before any filter, so the summary can say "8 of 34". */
  totalUnfiltered: number;
  /** From the unfiltered set, so choosing one does not collapse the select to that name. */
  owners: string[];
}

/**
 * Takes the partner's whole list, newest first, as `listReferrals` returns it. Merge, then slice: the
 * lists are read in full for the counts anyway. Push LIMIT down only if a partner ever has thousands of
 * referrals.
 */
export function pageReferrals(
  all: PortalReferral[],
  query: PortalReferralQuery & { stalledDays: number },
): PortalReferralPage {
  const owners = [...new Set(all.map((r) => r.ownerName).filter((n): n is string => !!n))].sort(
    (a, b) => a.localeCompare(b),
  );

  const needle = query.q?.trim().toLowerCase();
  const matched = all.filter((r) => {
    if (query.view && !matchesView(r, query.view, query.stalledDays)) return false;
    if (query.stage && r.stage !== query.stage) return false;
    if (query.phase && referralPhase(r.stage) !== query.phase) return false;
    if (query.owner && r.ownerName !== query.owner) return false;
    if (needle) {
      const haystack = `${r.companyName ?? ""} ${r.personName}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  if (query.sort === "days") {
    // A finished referral has no days at its stage: blanks sort to the end either way.
    const sign = query.dir === "asc" ? 1 : -1;
    matched.sort((a, b) => {
      const av = a.open ? a.daysInStage : null;
      const bv = b.open ? b.daysInStage : null;
      if (av === null || bv === null) return av === bv ? 0 : av === null ? 1 : -1;
      return (av - bv) * sign;
    });
  } else if (query.dir === "asc") {
    // Already newest first out of `listReferrals`.
    matched.reverse();
  }

  const pageSize = query.pageSize ?? 25;
  const start = Math.max(0, ((query.page ?? 1) - 1) * pageSize);
  return {
    rows: matched.slice(start, start + pageSize),
    total: matched.length,
    totalUnfiltered: all.length,
    owners,
  };
}

/**
 * Someone else's referral is indistinguishable from one that does not exist. Filtered from the scoped list
 * in memory on purpose, so there is no second query that could drift out of scope.
 */
export async function getReferral(
  db: DbOrTx,
  partnerId: string,
  referralId: string,
): Promise<PortalReferral | null> {
  if (!referralId) return null;
  const all = await listReferrals(db, partnerId);
  // The lead id is the canonical URL. The deal id is a fallback, for a surface that holds only that.
  return all.find((r) => r.id === referralId) ?? all.find((r) => r.dealId === referralId) ?? null;
}

/**
 * Leaves out everything staff-facing: the owner, the commission percentage, the payment reference, the
 * internal notes and where the agreement is stored.
 */
export async function getPortalPartnerTerms(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalPartnerTerms | null> {
  const row = (
    await db
      .select({
        id: partners.id,
        name: partners.name,
        status: partners.status,
        partnershipNature: partners.partnershipNature,
        startDate: partners.startDate,
        createdAt: partners.createdAt,
        agreementSigned: partners.agreementSigned,
        agreementSignedAt: partners.agreementSignedAt,
        agreementFileName: partners.agreementFileName,
        agreementStoredName: partners.agreementStoredName,
      })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  if (!row) return null;
  return {
    partnerId: row.id,
    name: row.name,
    status: row.status,
    partnershipNature: row.partnershipNature,
    since: row.startDate ?? row.createdAt,
    agreementSigned: row.agreementSigned,
    agreementSignedAt: row.agreementSignedAt,
    // Offered only when a file is actually stored, whatever name was recorded.
    agreementFileName: row.agreementStoredName ? row.agreementFileName || "agreement" : null,
  };
}

interface PortalReferralSummary {
  byStage: Record<string, number>;
  /** The four steps, plus Not proceeding. */
  byPhase: Record<ReferralPhase, number>;
  open: number;
  won: number;
  notProceeding: number;
  stalled: number;
  onHold: number;
}

/** Over a list `listReferrals` already returned, so the home screen reads the referrals once. */
export function summariseReferrals(referrals: PortalReferral[], stalledDays: number): PortalReferralSummary {
  const byStage: Record<string, number> = {};
  const byPhase = Object.fromEntries(
    [...REFERRAL_PHASES, "not_proceeding"].map((p) => [p, 0]),
  ) as Record<ReferralPhase, number>;
  for (const r of referrals) {
    byStage[r.stage] = (byStage[r.stage] ?? 0) + 1;
    byPhase[referralPhase(r.stage)] += 1;
  }
  return {
    byStage,
    byPhase,
    open: referrals.filter((r) => r.open).length,
    won: referrals.filter((r) => r.stage === "won").length,
    notProceeding: referrals.filter((r) => r.stage === "not_proceeding").length,
    // The same threshold the list marks.
    stalled: referrals.filter((r) => isStalled(r, stalledDays)).length,
    onHold: referrals.filter((r) => r.stage === ON_HOLD).length,
  };
}
