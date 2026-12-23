import { getSettings } from "@/modules/settings/registry";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, partnerPayouts, partners, pipelineStages } from "@/db/schema";
import { commissionTerms, type CommissionTerms } from "@/modules/partners/commission";
import { isTestDeal } from "@/modules/test-records/service";
import { rungIndex, stageRung, type ReferralStage, type StageFlags } from "./ladder";
import { listReferrals } from "./repository";
import { portalWindow, type PortalWindow } from "./window";

/**
 * What a partner is shown about money (PRD P-4).
 *
 * The governing rule: **the portal shows what has been paid, never what is
 * owed.** Fennec does not track collections — it does not know what has been
 * invoiced or received — so any "owed" figure would be a guess, and a guess on
 * a partner's own screen reads as a commitment. Pipeline value and the agreed
 * percentage are shown as two separate facts; the partner can do arithmetic we
 * have not endorsed. That is a decision, not an omission.
 *
 * `partner_payouts` is already authoritative and carries everything needed, so
 * this module renders that ledger and invents no number beside it. Net paid is
 * the same sum `getPartnerNetPaid` makes on the staff side, over the same rows,
 * both leaving out a payout on a test record (Bastian's PRD of 5 October, section
 * 5 rule 7: every number leaves a test record out). The ledger and the total
 * read the same rows, so the lines a partner sees always add up to the figure
 * above them.
 *
 * See `./auth.ts` for why this module registers no MCP tools.
 */

/** Money crosses this boundary as a string of minor units, per the house rule. */
export interface PortalPayoutLine {
  id: string;
  /** The partner's own deal it was paid on, so a line can open its referral. */
  dealId: string;
  paidOn: string;
  dealTitle: string;
  /** Minor units, signed. Negative is a clawback. */
  amountCentimes: string;
  currency: string;
  reference: string | null;
  /**
   * A clawback is its own dated negative line, never netted silently into a
   * total — that is how a ledger stops matching a partner's bank statement,
   * and how disputes start.
   */
  clawback: boolean;
}

export interface PortalNetPaid {
  currency: string;
  netCentimes: string;
}

/**
 * The partner's agreed share on one deal.
 *
 * `deals.partner_pct` is NOT NULL DEFAULT '0' and is binding only once
 * `partner_pct_confirmed_at` is set. Rendering the raw column on an unconfirmed
 * deal shows **0%**, which reads as "you are getting nothing" — the worst
 * possible false statement to put in front of a partner. Unconfirmed is
 * therefore a different state, not a number.
 */
export type PortalPercentage =
  | { agreed: true; pct: string }
  /** A partner paid a fixed amount per won deal (PART-12): the amount is the agreement, on every deal. */
  | { agreed: true; fixed: { amountCentimes: string; currency: string } }
  | { agreed: false };

export function portalPercentage(
  deal: {
    partnerPct: string | null;
    partnerPctConfirmedAt: Date | null;
    partnerAttributionConflict?: boolean;
  },
  /** The partner's own terms; a share when left out. */
  terms: CommissionTerms = { kind: "share", pct: null },
): PortalPercentage {
  // A deal flagged as an attribution conflict still belongs to them and still
  // appears; its percentage stays unagreed until a human resolves it.
  if (deal.partnerAttributionConflict) return { agreed: false };
  if (terms.kind === "fixed") return { agreed: true, fixed: { amountCentimes: terms.amountCentimes.toString(), currency: terms.currency } };
  if (!deal.partnerPctConfirmedAt) return { agreed: false };
  if (deal.partnerPct === null) return { agreed: false };
  return { agreed: true, pct: deal.partnerPct };
}

/**
 * Whether a deal's value may be shown.
 *
 * Bastian's call, and the recommendation is yes — on their own deals, from
 * Qualified onward. A partner who knows their percentage will estimate the
 * value regardless, and an estimate they cannot check is worse for us than the
 * real figure. Gated at Qualified because a deal below it has no value worth
 * quoting.
 *
 * That reasoning is Codefox's, and a client whose partner agreements say
 * otherwise had no way to disagree without a deploy — this header used to read
 * "flip this one constant", which is a deploy dressed up as a switch. The
 * answer now lives in `portal_show_deal_value` (settings registry), whose
 * fallback keeps Bastian's yes for every instance that never touches it.
 *
 * The value is passed IN rather than read here: this module must not import
 * the registry, which imports the code defaults from modules like this one.
 */

export function portalDealValue(
  deal: { valueCentimes: bigint | null; currency: string },
  /** The deal's stage: its role and won or lost flags decide the rung. */
  stageFlags: StageFlags = {},
  /** This instance's `portal_show_deal_value`. */
  show = true,
): { amountCentimes: string; currency: string } | null {
  if (!show) return null;
  if (deal.valueCentimes === null) return null;
  const rung = rungIndex(stageRung(stageFlags));
  const qualified = rungIndex("qualified");
  if (rung === null || qualified === null || rung < qualified) return null;
  return { amountCentimes: deal.valueCentimes.toString(), currency: deal.currency };
}

/**
 * Net paid, grouped by currency and never summed across currencies.
 *
 * Two totals side by side, not one converted figure: Fennec holds no exchange
 * rates, and a rate we picked would be a number the partner could hold us to.
 * The staff side's sum (`getPartnerNetPaid`) over the same rows, payouts on a
 * test record left out on both.
 */
export async function getPortalNetPaid(
  db: DbOrTx,
  partnerId: string,
): Promise<PortalNetPaid[]> {
  if (!partnerId) return [];
  const rows = await db
    .select({
      currency: partnerPayouts.currency,
      net: sql<string>`sum(${partnerPayouts.amountCentimes})::text`,
    })
    .from(partnerPayouts)
    .where(and(eq(partnerPayouts.partnerId, partnerId), sql`NOT ${isTestDeal(partnerPayouts.dealId)}`))
    .groupBy(partnerPayouts.currency)
    .orderBy(partnerPayouts.currency);
  return rows.map((r) => ({ currency: r.currency, netCentimes: BigInt(r.net ?? "0").toString() }));
}

/**
 * The partner's own payout ledger, newest first.
 *
 * Scoped by partner id from the session like every other portal read, and
 * optionally narrowed to one deal for the referral detail screen. Emits the
 * four fields P-4 asks for — date, deal, amount, reference. `notes` is the
 * staff's private column on the row and is deliberately not selected.
 */
export async function listPortalPayouts(
  db: DbOrTx,
  partnerId: string,
  filters: { dealId?: string } = {},
): Promise<PortalPayoutLine[]> {
  if (!partnerId) return [];
  const rows = await db
    .select({
      id: partnerPayouts.id,
      dealId: partnerPayouts.dealId,
      paidOn: partnerPayouts.paidOn,
      dealTitle: deals.title,
      amountCentimes: partnerPayouts.amountCentimes,
      currency: partnerPayouts.currency,
      reference: partnerPayouts.reference,
    })
    .from(partnerPayouts)
    .innerJoin(deals, eq(deals.id, partnerPayouts.dealId))
    .where(
      and(
        eq(partnerPayouts.partnerId, partnerId),
        filters.dealId ? eq(partnerPayouts.dealId, filters.dealId) : undefined,
        sql`NOT ${isTestDeal(partnerPayouts.dealId)}`,
      ),
    )
    .orderBy(desc(partnerPayouts.paidOn), desc(partnerPayouts.createdAt));

  return rows.map((r) => ({
    id: r.id,
    dealId: r.dealId,
    paidOn: r.paidOn,
    dealTitle: r.dealTitle,
    amountCentimes: r.amountCentimes.toString(),
    currency: r.currency,
    reference: r.reference,
    clawback: r.amountCentimes < 0n,
  }));
}

/** The percentage and value facts for one of the partner's own deals. */
interface PortalDealTerms {
  dealId: string;
  percentage: PortalPercentage;
  value: { amountCentimes: string; currency: string } | null;
  /**
   * The date Codefox first collected revenue on this deal, or null.
   *
   * Carried so a caller can derive the commission window for THIS deal rather
   * than looking it up in a list that deliberately excludes some of them —
   * `listPortalWindows` drops lost deals, and a caller matching on deal id
   * cannot tell "this deal has no window" apart from "this deal's window has
   * not started". Those are different sentences to put in front of a partner.
   */
  revenueStartedOn: string | null;
}

export async function getPortalDealTerms(
  db: DbOrTx,
  partnerId: string,
  dealId: string,
): Promise<PortalDealTerms | null> {
  if (!partnerId || !dealId) return null;
  const row = (
    await db
      .select({
        id: deals.id,
        partnerPct: deals.partnerPct,
        partnerPctConfirmedAt: deals.partnerPctConfirmedAt,
        partnerAttributionConflict: deals.partnerAttributionConflict,
        valueCentimes: deals.valueCentimes,
        currency: deals.currency,
        revenueStartedOn: deals.referralRevenueStartedOn,
        commissionKind: partners.commissionKind,
        commissionPct: partners.commissionPct,
        commissionFixedCentimes: partners.commissionFixedCentimes,
        commissionFixedCurrency: partners.commissionFixedCurrency,
        stageRole: pipelineStages.role,
        stageIsWon: pipelineStages.isWon,
        stageIsLost: pipelineStages.isLost,
      })
      .from(deals)
      .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
      // The partner's terms only (PART-12); its standing share never leaves this read.
      .innerJoin(partners, eq(partners.id, deals.partnerId))
      // The deal id is a second predicate on a query already scoped to the
      // session's partner — never the primary lookup.
      .where(and(eq(deals.id, dealId), eq(deals.partnerId, partnerId)))
      .limit(1)
  )[0];
  if (!row) return null;
  return {
    dealId: row.id,
    percentage: portalPercentage(row, commissionTerms(row)),
    value: portalDealValue(
      row,
      { role: row.stageRole, isWon: row.stageIsWon, isLost: row.stageIsLost },
      (await getSettings(db)).portalShowDealValue,
    ),
    revenueStartedOn: row.revenueStartedOn,
  };
}

/**
 * Whether this partner has any share agreed: standing terms on the partnership, a share confirmed on one of its deals,
 * or a payment already made (somebody paid before the terms were written down here). How long a share is paid for is a term too, and the portal states it only to somebody it was agreed with: a
 * new partner read "Your share is paid for 12 months", the programme's untouched default, with no share agreed at all.
 */
export async function hasAgreedShare(db: DbOrTx, partnerId: string): Promise<boolean> {
  if (!partnerId) return false;
  const [partner] = await db
    .select({
      commissionKind: partners.commissionKind,
      commissionPct: partners.commissionPct,
      commissionFixedCentimes: partners.commissionFixedCentimes,
      commissionFixedCurrency: partners.commissionFixedCurrency,
    })
    .from(partners)
    .where(eq(partners.id, partnerId))
    .limit(1);
  if (!partner) return false;
  const standing = commissionTerms(partner);
  if (standing.kind === "fixed" || standing.pct !== null) return true;
  const [agreed] = await db
    .select({ id: deals.id })
    .from(deals)
    .where(and(eq(deals.partnerId, partnerId), isNotNull(deals.partnerPctConfirmedAt)))
    .limit(1);
  if (agreed) return true;
  const [paid] = await db.select({ id: partnerPayouts.id }).from(partnerPayouts).where(eq(partnerPayouts.partnerId, partnerId)).limit(1);
  return paid !== undefined;
}

/** One referral that became a deal, with what the partner earns on it. */
export interface PortalShare {
  /** The referral's own id, for its page. */
  referralId: string;
  dealId: string;
  companyName: string | null;
  personName: string;
  stage: ReferralStage;
  percentage: PortalPercentage;
  value: { amountCentimes: string; currency: string } | null;
  window: PortalWindow;
  /** Net paid on this deal, one entry per currency. Empty until something is paid. */
  paid: PortalNetPaid[];
}

/**
 * Every referral of this partner's that became a deal, with its agreed share,
 * its value, its commission window and what has been paid on it: the Earnings
 * screen's answer to "what am I earning on what?".
 *
 * Built only from this module's own scoped reads (`listReferrals`,
 * `getPortalDealTerms`, `listPortalPayouts`), each taking the session's partner
 * id first, so it can show nothing those three would not. No owed or expected
 * figure: the share and the value stay two facts, as P-4 has them.
 *
 * ponytail: one terms read per deal. A partner's deals number in the tens; read
 * the terms in one query if that ever stops being true.
 */
export async function listPortalShares(
  db: DbOrTx,
  partnerId: string,
  months: number,
): Promise<PortalShare[]> {
  if (!partnerId) return [];
  const [referrals, lines, { portalClosingSoonDays }] = await Promise.all([
    listReferrals(db, partnerId),
    listPortalPayouts(db, partnerId),
    getSettings(db),
  ]);
  const withDeals = referrals.filter((r) => r.dealId);
  const terms = await Promise.all(withDeals.map((r) => getPortalDealTerms(db, partnerId, r.dealId!)));
  return withDeals.flatMap((r, i) => {
    const t = terms[i];
    if (!t) return [];
    const paid = new Map<string, bigint>();
    for (const line of lines) {
      if (line.dealId !== t.dealId) continue;
      paid.set(line.currency, (paid.get(line.currency) ?? 0n) + BigInt(line.amountCentimes));
    }
    return [
      {
        referralId: r.id,
        dealId: t.dealId,
        companyName: r.companyName,
        personName: r.personName,
        stage: r.stage,
        percentage: t.percentage,
        value: t.value,
        window: portalWindow(t.revenueStartedOn, months, portalClosingSoonDays),
        paid: [...paid].map(([currency, net]) => ({ currency, netCentimes: net.toString() })),
      },
    ];
  });
}
