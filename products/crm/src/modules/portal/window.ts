import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, deals, pipelineStages } from "@/db/schema";
import { businessDateString } from "@/common/business-days";
import { referralPeriodEnd } from "@/modules/partners/referral-period";
import { getSettings } from "@/modules/settings/registry";
import { isTestDeal } from "@/modules/test-records/service";

/**
 * The commission window, as a partner sees it (PRD P-5).
 *
 * This is the answer to Bastian's "when deal contracts are coming to a close":
 * not the sale closing and not the delivery engagement ending, but **the
 * commission window running out** — the date a referral stops paying them.
 * He asked for it so partners can manage their own pipeline: when three
 * windows close next quarter, that is the quarter they need new introductions
 * in, and the portal is where they should be able to see it coming without
 * asking us.
 *
 * The arithmetic is not repeated here. `referralPeriodEnd` in
 * `modules/partners/referral-period.ts` already derives the end date —
 * `referral_period_months` on, the day clamped to a short month's last — and
 * the staff side renders the same function on the deal page. One
 * implementation means the portal and the CRM cannot quote a partner two
 * different dates.
 *
 * The window is derived, never stored, from two inputs: the instance's
 * `referral_period_months`, and `referral_revenue_started_on` — a date a human
 * sets on the deal when revenue is first collected.
 *
 * One thing this module deliberately cannot know: Bastian's caveat that the
 * window runs "subject to the deal still being a paid client". Fennec tracks no
 * collections and no churn, so nothing here can tell whether a client is still
 * paying. The dates are therefore stated as the schedule, never as a promise,
 * and the copy on the screens says so — in the instance's own words,
 * `partner_terms_note`, which is where that caveat lives.
 *
 * See `./auth.ts` for why this module registers no MCP tools.
 */

/**
 * Under `portal_closing_soon_days` left (default 60), a running window reads as
 * a warning rather than a fact. Two months is roughly one sales cycle: enough
 * notice for a partner to do something about it, which is the entire point of
 * showing it. The team's since the configuration plan's Day 6 (PART-13),
 * changed on a partner's Portal access card.
 */
export type PortalWindowState = "not_started" | "running" | "ended";

export interface PortalWindow {
  state: PortalWindowState;
  /** The date Codefox first collected revenue. Null until someone records it. */
  startedOn: string | null;
  /** Derived, never stored. Null while the window has not started. */
  endsOn: string | null;
  /** Whole days from today to the end date. Null unless running. */
  daysRemaining: number | null;
  /** Running, and inside `portal_closing_soon_days`. */
  closingSoon: boolean;
}

const NOT_STARTED: PortalWindow = {
  state: "not_started",
  startedOn: null,
  endsOn: null,
  daysRemaining: null,
  closingSoon: false,
};

/**
 * Today as a plain ISO date, on the instance's business clock.
 *
 * It was UTC, which is the same day as `Asia/Dubai` for twenty of every
 * twenty-four hours and a different one for the other four. Two things read it
 * and both are dates a person judges against their own calendar: the default
 * proposal date on the deal page, and the partner portal's "days remaining"
 * on a commission window.
 */
export function todayIso(): string {
  return businessDateString();
}

/** Whole days between two plain ISO dates. Both are date-only, so UTC midnight
 *  on each side makes the difference exact and free of any DST arithmetic. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/**
 * The three states of P-5.
 *
 * "Not started" is a state, not a blank and not a zero: a partner looking at a
 * won deal with no revenue recorded yet has earned nothing *so far*, and an
 * empty cell reads as an error on our side rather than as the truth.
 *
 * The end date is inclusive — a window ending today has not ended. Rounding the
 * other way would tell a partner their commission stopped a day before it did.
 */
export function portalWindow(
  startedOn: string | null | undefined,
  months: number,
  closingSoonDays: number,
  today: string = todayIso(),
): PortalWindow {
  const endsOn = referralPeriodEnd(startedOn, months);
  // A malformed or absent start date cannot produce an end date, and inventing
  // one from a half-parsed string is worse than saying "not started".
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

export interface PortalDealWindow {
  dealId: string;
  dealTitle: string;
  companyName: string | null;
  window: PortalWindow;
}

/**
 * Every window this partner has, newest start first.
 *
 * Scoped by `partnerId` from the session like every other portal read; the deal
 * ids never come from the request.
 *
 * A window belongs to a deal that is **won**, or to one that has a revenue-start
 * date recorded even though its stage says otherwise — the second half matters
 * because the date is what actually starts the clock, and a deal that is paying
 * while sitting at the wrong stage is a bookkeeping lag, not a reason to hide a
 * partner's own window from them. Lost deals are excluded in both cases: a
 * commission window on a dead referral is a contradiction, and showing one
 * invites a question we would have to answer with "ignore that".
 */
export async function listPortalWindows(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalDealWindow[]> {
  if (!partnerId) return [];
  // Once for the whole list, so every window on the page runs for one period.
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
        // A test deal pays nobody (Bastian's PRD, section 5 rule 7).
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

/** The windows a partner should act on — the ones closing inside `portal_closing_soon_days`. */
export function closingSoon(windows: PortalDealWindow[]): PortalDealWindow[] {
  return windows
    .filter((w) => w.window.closingSoon)
    .sort((a, b) => (a.window.endsOn ?? "").localeCompare(b.window.endsOn ?? ""));
}

/**
 * The terms the portal's sentences state, in the shape those messages take:
 * how long a window runs and the condition it runs under. `hasNote` is what
 * they select on, so a blank condition drops its clause and its comma.
 */
export async function commissionTerms(
  db: DbOrTx,
): Promise<{ months: number; note: string; hasNote: "yes" | "no"; days: number; stalledDays: number }> {
  const { referralPeriodMonths, partnerTermsNote, portalClosingSoonDays, portalStalledDays } = await getSettings(db);
  // `days`: the closing-soon line the sentences say (`portal_closing_soon_days`), and `stalledDays` the other line the portal draws.
  return { months: referralPeriodMonths, note: partnerTermsNote, hasNote: partnerTermsNote ? "yes" : "no", days: portalClosingSoonDays, stalledDays: portalStalledDays };
}
