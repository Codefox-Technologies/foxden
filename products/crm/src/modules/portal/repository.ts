import { and, desc, eq, inArray, isNotNull, ne, notExists, sql } from "drizzle-orm";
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
 * The scoping law (PRD P-2).
 *
 * One rule, written once, enforced by shape rather than by discipline: **every
 * function in this file takes `partnerId` as its first argument, and that id
 * comes from the session and never from the request.** A route may take an id
 * in the URL, but that id is only ever a *second* predicate on a query already
 * filtered by the session's partner.
 *
 * A referral belonging to someone else therefore returns null, and the route
 * renders a 404 rather than a 403 — a 403 confirms the record exists, which is
 * itself a leak.
 *
 * Only five tables are reachable from this module: `leads`, `contacts`,
 * `companies`, `deals` and `partner_payouts` (the last in `money.ts`).
 * Everything else in the schema — activities, audit, tasks, calls, meetings,
 * emails, proposals, predictions, other partners, other partners' payouts — is
 * not filtered here. It is never queried.
 *
 * Responses built from these functions go through the explicit mappers below,
 * which name every field they emit. Nothing spreads a Drizzle row. That is the
 * difference between "we remembered to strip `lost_reason`" and "`lost_reason`
 * was never in the object": when a column is added to `deals` next quarter, the
 * portal does not silently start publishing it.
 *
 * See `./auth.ts` for why this module registers no MCP tools.
 */

/** What a partner is shown for one referral. Every field is deliberate. */
export interface PortalReferral {
  /** The lead id where a lead exists, else the deal id. Stable across conversion. */
  id: string;
  /**
   * The partner's own deal, once there is one — the key the detail screen uses
   * to pull the terms, the window and the payouts, each of which re-scopes to
   * the same partner rather than trusting this id.
   */
  dealId: string | null;
  companyName: string | null;
  personName: string;
  stage: ReferralStage;
  /**
   * The name of the stage the partner's own deal sits in, where the portal has
   * no word of its own for it: a stage the instance renamed or added. Null
   * otherwise, and always null once the referral has ended — a lost stage's
   * name can carry the reason, and the portal shows the fact, never why; a won
   * stage's ("Paid") can promise a commission that has not started.
   */
  stageName: string | null;
  open: boolean;
  /** Days at the current rung — the honest answer to "is this moving?". */
  daysInStage: number | null;
  /** Who at Codefox to chase. A name, never an address. */
  ownerName: string | null;
  /** Forecast decision date on an open deal. */
  expectedDecisionOn: string | null;
  /** When it stopped, for a referral that is not proceeding. The date, never the reason. */
  endedOn: string | null;
  introducedOn: string;
  /**
   * The rungs we can actually date, and when.
   *
   * Fennec records a timestamp for some transitions and not others — there is
   * no history table, only the milestone columns that reporting needed. Rather
   * than invent the missing ones, the detail screen marks every rung at or
   * below the current position as reached and prints a date only where one
   * exists. A blank is honest; a guessed date on a partner's own timeline is
   * not.
   */
  reachedOn: Partial<Record<LadderRung, string>>;
}

/** The partnership terms as recorded, for the account screen. Read-only. */
interface PortalPartnerTerms {
  partnerId: string;
  name: string;
  status: string;
  /** Free-text as Bastian recorded it; shown verbatim, never parsed. */
  partnershipNature: string | null;
  /**
   * "Partner since": the partnership's recorded start date, else the day they were added, which is what Fennec's
   * partner page says. Never blank: a label with no date read as a missing record.
   */
  since: string | Date;
  agreementSigned: boolean;
  agreementSignedAt: string | null;
  /**
   * The name of the signed copy we hold, so the account screen can offer it
   * back to them; null when no file was uploaded. The name only: where it is
   * stored stays on our side (`agreement.ts` reads it by partner id).
   */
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

/**
 * The business zone's calendar date for an instant.
 *
 * `toISOString().slice(0,10)` is the UTC day, and the CRM side of the same
 * record renders the business day — so a deal created at 02:00 in Dubai showed
 * one date to the rep and the day before to the partner who referred it.
 */
function isoDate(value: Date | null | undefined): string | null {
  return value ? businessDateString(value) : null;
}

/**
 * The one place a raw row becomes a partner-facing object. Every field is named;
 * nothing is spread. Adding a column to `deals` or `leads` cannot leak through
 * here — it has to be written in on purpose.
 */
function toPortalReferral(
  row: ReferralRow,
  /** Where the deal's pipeline keeps its stages with a rung, when its own stage has none. */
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
    // Open referrals only: a lost stage's name can carry the reason and a won
    // stage's can promise the payment (ladder.ts), so an ended one reads its rung.
    stageName: open
      ? ownStageName({ role: row.dealStageRole, showsOwnName: row.dealStageShowsOwnName, name: row.dealStageName })
      : null,
    open,
    // A converted referral's clock is its deal's stage; before conversion the
    // lead's own last movement is the only signal there is.
    daysInStage: days(row.dealId ? row.stageEnteredAt : row.leadUpdatedAt),
    ownerName: row.ownerName,
    // Only while it is still live — a forecast date on a finished referral is
    // noise at best and a false promise at worst.
    expectedDecisionOn: open ? row.expectedClose : null,
    endedOn: open ? null : isoDate(row.lostAt ?? row.disqualifiedAt),
    introducedOn: isoDate(row.createdAt)!,
    reachedOn: milestones(row),
  };
}

/**
 * The rungs Fennec happens to have a date for.
 *
 * `received` is when the introduction was recorded. `discovery_held` and
 * `qualified` come from the lead's milestone columns; `won` from the deal's.
 * The rest genuinely have no recorded moment, and are left out rather than
 * approximated from `updated_at`, which moves for reasons that have nothing to
 * do with progress.
 */
function milestones(row: ReferralRow): Partial<Record<LadderRung, string>> {
  const reached: Partial<Record<LadderRung, string>> = {};
  const put = (rung: LadderRung, value: Date | null) => {
    const iso = isoDate(value);
    if (iso) reached[rung] = iso;
  };
  put("received", row.createdAt);
  put("discovery_held", row.discoveryCompletedAt);
  // A deal-only referral was never a lead, so its qualification is the moment
  // the deal was created — the earliest point it can truthfully be dated.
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
  // The partner's own deal's stage, by its name, and where it sits — so one the
  // ladder has never heard of is named and placed rather than read as Qualified.
  dealStageName: pipelineStages.name,
  dealStagePosition: pipelineStages.position,
  dealPipelineId: pipelineStages.pipelineId,
  // Carried so a stage the ladder has never heard of still ends correctly.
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

/**
 * The ways a partner slices their own list.
 *
 * `stalled` is a subset of `open` rather than a fourth state: the overview has
 * always counted these, and until now the list gave no way to find out *which*
 * ones they were.
 */
export type PortalReferralView = "open" | "won" | "not_proceeding" | "stalled";

/**
 * No movement in `stalledDays`: the team's `portal_stalled_days` (default 30;
 * PART-13, the configuration plan's Day 6, changed on a partner's Portal access
 * card). One rule, because two screens read it (the overview counts them, the
 * list marks them) and a threshold spelled twice is a threshold that drifts.
 */
export function isStalled(r: PortalReferral, stalledDays: number): boolean {
  // On hold is open but parked on purpose: it is not supposed to move, so it
  // is never "stalled".
  return r.open && r.stage !== ON_HOLD && (r.daysInStage ?? 0) >= stalledDays;
}

function matchesView(r: PortalReferral, view: PortalReferralView, stalledDays: number): boolean {
  // Three views, not two: "won" and "not proceeding" are both closed, and
  // collapsing them would file a partner's wins next to their dead ends.
  if (view === "open") return r.open;
  if (view === "stalled") return isStalled(r, stalledDays);
  return r.stage === view;
}

/**
 * A referral is a lead, or a deal that never was one.
 *
 * A test record is no referral (Bastian's PRD, section 5 rule 7): the overview's
 * counts and the list's tabs are read from this, so both leave it out.
 *
 * Both halves are scoped to the session's partner independently. The deal is
 * joined onto a lead only when the deal ALSO carries this partner's id — if a
 * human re-attributed the deal to someone else, its current stage is not this
 * partner's to see, and the referral falls back to the last rung we can state
 * truthfully (see `referralStage`).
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
  // Where each pipeline keeps its stages with a role, read only when a deal
  // sits in a stage whose role has no rung: that is the only stage `stageRung` places
  // by position. Roles and positions only; nothing here reaches the partner.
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

/** What the list screen asks for. Everything is optional; nothing is a default. */
interface PortalReferralQuery {
  view?: PortalReferralView;
  /** Free text over the company and the person — the two names on the row. */
  q?: string;
  /** One contact at the client, by the name the list already prints. */
  owner?: string;
  /** One rung of the ladder. */
  stage?: ReferralStage;
  /** One of the four steps a partner follows (`ladder.ts`). */
  phase?: ReferralPhase;
  sort?: "introduced" | "days";
  dir?: "asc" | "desc";
  /** 1-indexed, like every other list in the product. */
  page?: number;
  pageSize?: number;
}

interface PortalReferralPage {
  rows: PortalReferral[];
  /** Matching the filters — what the pager counts and the summary reports. */
  total: number;
  /** Before any filter, so the summary can say "8 of 34". */
  totalUnfiltered: number;
  /**
   * Every contact this partner has, whatever the filters. Taken from the
   * unfiltered set so choosing one does not collapse the select to that one
   * name and strand the reader with no way back.
   */
  owners: string[];
}

/**
 * One page of the partner's referrals, filtered and sorted — the arithmetic
 * half, so the sort's blanks and the page's edges have a test that needs no
 * database. Takes the partner's whole list, newest first, as `listReferrals`
 * returns it.
 *
 * The list screen used to render every row this partner had ever been
 * attributed, which is also what `getReferral` and `getPortalOverview` need —
 * so the filtering happens after the merge rather than inside either query.
 * The screen calls `listReferrals` and this separately, because it needs the
 * unpaged list to count the buckets its tabs name.
 *
 * ponytail: merge-then-slice. Both halves are already read in full for the
 * counts; push LIMIT down into each of them only if a partner ever carries
 * more than a few thousand referrals.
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
    // A finished referral has no days-at-this-stage, and the list prints an em
    // dash for it. Sorting those to the end either way keeps the rows the
    // column is about together, rather than splitting them around the blanks.
    const sign = query.dir === "asc" ? 1 : -1;
    matched.sort((a, b) => {
      const av = a.open ? a.daysInStage : null;
      const bv = b.open ? b.daysInStage : null;
      if (av === null || bv === null) return av === bv ? 0 : av === null ? 1 : -1;
      return (av - bv) * sign;
    });
  } else if (query.dir === "asc") {
    // Already newest-first out of `listReferrals`; oldest-first is the reverse.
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
 * One referral, by id.
 *
 * `referralId` is a second predicate on a query already filtered by the
 * session's partner — never the primary lookup. Someone else's referral is
 * indistinguishable from one that does not exist.
 *
 * Filtering the scoped list in memory rather than issuing a narrower query is a
 * deliberate trade: it guarantees the detail view and the list view resolve a
 * referral through exactly the same scoping, so there is no second query that
 * could drift out of scope. A partner's referral count is in the tens; if that
 * ever stops being true, push the id into both halves of `listReferrals` rather
 * than writing a separate lookup.
 */
export async function getReferral(
  db: DbOrTx,
  partnerId: string,
  referralId: string,
): Promise<PortalReferral | null> {
  if (!referralId) return null;
  const all = await listReferrals(db, partnerId);
  // A referral is keyed by its lead id wherever it began as one, so a surface
  // holding only a deal id -- the closing-windows card on the overview -- would
  // 404 on the partner's own record. The deal id is a fallback, never the first
  // match: the lead id stays the canonical URL.
  return all.find((r) => r.id === referralId) ?? all.find((r) => r.dealId === referralId) ?? null;
}

/**
 * The partner's own record, for the account screen.
 *
 * Excludes everything staff-facing on the row — the owner, the commission
 * percentage, the payment reference, the internal notes, the agreement file.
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

/**
 * The companies this partner introduced, excluding their own employer.
 *
 * `getPartnerSummary` already makes this exclusion on the staff side and it
 * matters more here: a partner's own company carries their `partner_id`, and
 * listing it back to them as something they "introduced" is both wrong and
 * confusing.
 */
export async function listIntroducedCompanies(
  db: DbOrTx,
  partnerId: string,
): Promise<{ id: string; name: string }[]> {
  const self = (
    await db
      .select({ contactId: partners.contactId, companyId: partners.companyId })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  if (!self) return [];
  return db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(
      self.companyId
        ? and(eq(companies.partnerId, partnerId), ne(companies.id, self.companyId))
        : eq(companies.partnerId, partnerId),
    )
    .orderBy(companies.name);
}

/**
 * The people this partner introduced, excluding their own contact row — same
 * reason as above.
 */
export async function listIntroducedPeople(
  db: DbOrTx,
  partnerId: string,
): Promise<{ id: string; name: string; companyName: string | null }[]> {
  const self = (
    await db
      .select({ contactId: partners.contactId })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  if (!self) return [];
  const rows = await db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      companyName: companies.name,
    })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(eq(contacts.partnerId, partnerId), ne(contacts.id, self.contactId)))
    .orderBy(contacts.lastName);
  return rows.map((r) => ({
    id: r.id,
    name: `${r.firstName} ${r.lastName}`.trim(),
    companyName: r.companyName,
  }));
}

/** What the home screen counts, from one partner's referrals. */
interface PortalReferralSummary {
  byStage: Record<string, number>;
  /** The four steps a partner follows, plus Not proceeding. */
  byPhase: Record<ReferralPhase, number>;
  open: number;
  won: number;
  notProceeding: number;
  stalled: number;
  onHold: number;
}

/**
 * The counts, as arithmetic over a list `listReferrals` already returned — so
 * the home screen reads the partner's referrals once and draws both the counts
 * and the latest few from the same rows.
 */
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
    // The prompt to ring their contact at our end. Same threshold the list marks.
    stalled: referrals.filter((r) => isStalled(r, stalledDays)).length,
    onHold: referrals.filter((r) => r.stage === ON_HOLD).length,
  };
}

/** Counts for the overview, derived from the same scoped read. */
export async function getPortalOverview(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalReferralSummary> {
  return summariseReferrals(await listReferrals(db, partnerId), (await getSettings(db)).portalStalledDays);
}
