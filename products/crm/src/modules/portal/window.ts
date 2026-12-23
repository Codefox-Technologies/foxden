import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, deals, pipelineStages } from "@/db/schema";
import { businessDateString } from "@/common/business-days";
import { referralPeriodEnd } from "@/modules/partners/referral-period";
import { getSettings } from "@/modules/settings/registry";
import { isTestDeal } from "@/modules/test-records/service";

/**
 * The commission window: when a referral stops paying the partner. The end date comes from
 * `referralPeriodEnd` (`modules/partners/referral-period.ts`), as on the staff side, so the two cannot
 * quote different dates. Derived, never stored. Fennec tracks no collections, so it cannot know whether a
 * client is still paying: the dates are stated as the schedule, never as a promise (`partner_terms_note`).
 * No MCP tool for this module; see `./auth.ts`.
 */

/** Under `portal_closing_soon_days` left, a running window reads as a warning. */
export type PortalWindowState = "not_started" | "running" | "ended";

export interface PortalWindow {
  state: PortalWindowState;
  /** When revenue was first collected. Null until someone records it. */
  startedOn: string | null;
  /** Derived, never stored. Null while the window has not started. */
  endsOn: string | null;
  /** Whole days. Null unless running. */
  daysRemaining: number | null;
  closingSoon: boolean;
}

const NOT_STARTED: PortalWindow = {
  state: "not_started",
  startedOn: null,
  endsOn: null,
  daysRemaining: null,
  closingSoon: false,
};

/** On the instance's business clock, not UTC. */
export function todayIso(): string {
  return businessDateString();
}

/** Both are date-only, so UTC midnight on each side makes the difference exact, with no DST arithmetic. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * "Not started" is a state, not a blank and not a zero. The end date is inclusive: a window ending today
 * has not ended.
 */
export function portalWindow(
  startedOn: string | null | undefined,
  months: number,
  closingSoonDays: number,
  today: string = todayIso(),
): PortalWindow {
  const endsOn = referralPeriodEnd(startedOn, months);
  // No usable start date means "not started", never an invented end.
  if (!endsOn) return NOT_STARTED;

  const start = (startedOn ?? "").trim();
  if (today > endsOn) {
    return { state: "ended", startedOn: start, endsOn, daysRemaining: null, closingSoon: false };
  }
  const daysRemaining = Math.max(0, daysBetween(today, endsOn));
  return {
    state: "running",
    startedOn: start,
    endsOn,
    daysRemaining,
    closingSoon: daysRemaining <= closingSoonDays,
  };
}

interface PortalDealWindow {
  dealId: string;
  dealTitle: string;
  companyName: string | null;
  window: PortalWindow;
}

/**
 * Newest start first, scoped by the session's `partnerId`. A window belongs to a won deal, or to one with
 * a revenue start date whatever its stage, because the date is what starts the clock. Lost deals are left
 * out in both cases.
 */
export async function listPortalWindows(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalDealWindow[]> {
  if (!partnerId) return [];
  // Once for the whole list, so every window runs for one period.
  const { referralPeriodMonths, portalClosingSoonDays } = await getSettings(db);
  const rows = await db
    .select({
      dealId: deals.id,
      dealTitle: deals.title,
      companyName: companies.name,
      startedOn: deals.referralRevenueStartedOn,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .where(
      and(
        eq(deals.partnerId, partnerId),
        eq(pipelineStages.isLost, false),
        or(eq(pipelineStages.isWon, true), isNotNull(deals.referralRevenueStartedOn)),
        // A test deal pays nobody.
        sql`NOT ${isTestDeal(deals.id)}`,
      ),
    );

  return rows
    .map((r) => ({
      dealId: r.dealId,
      dealTitle: r.dealTitle,
      companyName: r.companyName,
      window: portalWindow(r.startedOn, referralPeriodMonths, portalClosingSoonDays),
    }))
    .sort((a, b) => (b.window.startedOn ?? "").localeCompare(a.window.startedOn ?? ""));
}

export function closingSoon(windows: PortalDealWindow[]): PortalDealWindow[] {
  return windows
    .filter((w) => w.window.closingSoon)
    .sort((a, b) => (a.window.endsOn ?? "").localeCompare(b.window.endsOn ?? ""));
}

/** `hasNote` is what the messages select on, so a blank condition drops its clause and its comma. */
export async function commissionTerms(
  db: DbOrTx,
): Promise<{ months: number; note: string; hasNote: "yes" | "no"; days: number; stalledDays: number }> {
  const { referralPeriodMonths, partnerTermsNote, portalClosingSoonDays, portalStalledDays } = await getSettings(db);
  // `days` is `portal_closing_soon_days`; `stalledDays` is the other line the portal draws.
  return { months: referralPeriodMonths, note: partnerTermsNote, hasNote: partnerTermsNote ? "yes" : "no", days: portalClosingSoonDays, stalledDays: portalStalledDays };
}
