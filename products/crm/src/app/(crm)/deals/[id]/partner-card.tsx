import { getTranslations } from "next-intl/server";
import type { deals } from "@/db/schema";
import { formatCentimes } from "@/common/money";
import { ReferralPartner } from "@/components/record/referral-partner";
import { Badge, Pager, formatDate } from "@/components/ui";
import {
  commissionSplit,
  commissionTerms,
  defaultPartnerPct,
  expectedPartnerPayout,
  partnerPctCeiling,
  payoutCurrency,
} from "@/modules/partners/commission";
import { isPastReferralPeriod, referralPeriodEnd } from "@/modules/partners/referral-period";
import type { listPartnerPayouts, getDealNetPaid } from "@/modules/partners/repository";
import { ConfirmSplitForm } from "./confirm-split-form";
import { Popup } from "@/components/popup";
import { RecordPayoutForm } from "./record-payout-form";
import { RevenueStartForm } from "./revenue-start-form";
import { PoolSplitSetting } from "../../card-setting";
import type { PartnerPoolSplit } from "@/modules/settings/registry";

type Deal = typeof deals.$inferSelect;

/**
 * The referral partner on this opportunity, in one card: who is credited (the
 * lead page's card, `ReferralPartner`), then the split agreed with them, the
 * referral period and what has been paid. It used to be three cards
 * (attribution, split, payouts) with four forms open on the page; each change
 * now opens in a dialog. Rendered only while the partners
 * module is on, and the split, period and payouts only once a partner is
 * credited — a deal attributed before the module was switched off keeps its
 * partner_id, and those parts carry write forms for a module the instance
 * does not have.
 */
export async function PartnerCard({
  deal,
  canConfirmSplit,
  attribution,
  pool,
  poolSplit,
  referralMonths,
  partnerMeta,
  payouts,
  netPaid,
  payoutPage,
  payoutPageSize,
  locale,
}: {
  deal: Deal;
  /** Only an admin or the deal owner may agree the split, set the period or record a payout. */
  canConfirmSplit: boolean;
  attribution: { current: { id: string; name: string } | null; options: { id: string; name: string }[] };
  pool: number;
  /** Who the pool is shared between when a share is suggested (`partner_pool_split`). */
  poolSplit: PartnerPoolSplit;
  referralMonths: number;
  partnerMeta: {
    standingPct: string | null;
    ownerRole: string | null;
    /** How the partner is paid (PART-12): `commissionTerms` reads these. */
    commissionKind: string;
    commissionPct: string | null;
    commissionFixedCentimes: bigint | null;
    commissionFixedCurrency: string | null;
  } | null;
  payouts: Awaited<ReturnType<typeof listPartnerPayouts>>;
  /** Net = payouts − clawbacks, one figure per currency; can sit negative between a clawback and the next payment. */
  netPaid: Awaited<ReturnType<typeof getDealNetPaid>>;
  payoutPage: number;
  payoutPageSize: number;
  locale: string;
}) {
  const [t, tp, tc] = await Promise.all([
    getTranslations("deals"),
    getTranslations("deals.page.partner"),
    getTranslations("common"),
  ]);

  // Referral split (PRD §4, §8). With a pool, the prefilled suggestion is its
  // equal split between the team's participants (`partner_pool_split`) — under
  // half the pool if the head of sales (an admin) brought
  // the partner, else a third — and the partner's standing commission % is shown as a hint. Without one it is the standing % itself.
  // Either way only a prefill, never applied.
  const split = commissionSplit(deal.partnerPct, pool);
  const splitConfirmed = deal.partnerPctConfirmedAt != null;
  const standingHint = partnerMeta?.standingPct ?? null;
  const suggestedPct = splitConfirmed ? deal.partnerPct : defaultPartnerPct(partnerMeta?.ownerRole === "admin", pool, standingHint, poolSplit);
  // The referral period (Bastian #1/#7): `referral_period_months` from the date
  // revenue was first collected. Derived end, never stored.
  const referralPeriodEndDate = referralPeriodEnd(deal.referralRevenueStartedOn, referralMonths);
  const hasPayouts = payouts.total > 0;
  // How the partner is paid (PART-12): a share agreed here, or a fixed amount per won deal, set on the partner.
  const terms = partnerMeta ? commissionTerms(partnerMeta) : ({ kind: "share", pct: null } as const);
  const fixedAmount = terms.kind === "fixed" ? formatCentimes(terms.amountCentimes, terms.currency) : null;
  const paidIn = payoutCurrency(deal.currency, terms);
  // What the partner is owed on this deal, against what has been paid, in the currency it is paid in.
  const expected = expectedPartnerPayout(
    { valueCentimes: deal.valueCentimes, currency: deal.currency, partnerPct: deal.partnerPct, agreed: splitConfirmed, won: deal.status === "won" },
    terms,
  );
  const expectedCommission = expected?.centimes ?? null;
  const paidInDealCurrency = netPaid.find((n) => n.currency === paidIn)?.netCentimes ?? 0n;
  const payoutShare =
    expectedCommission !== null && expectedCommission > 0n
      ? {
          paidPct: Number(((paidInDealCurrency > 0n ? paidInDealCurrency : 0n) * 100n) / expectedCommission),
          overPaid: paidInDealCurrency > expectedCommission,
        }
      : null;

  return (
    <ReferralPartner entity="deal" entityId={deal.id} attribution={attribution} conflict={deal.partnerAttributionConflict}>
      {deal.partnerId ? (
        <>
          {fixedAmount ? (
            <section className="space-y-1 border-t border-border/60 px-5 py-4" aria-label={t("referral.title")}>
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("referral.title")}</h3>
              {/* The amount is the agreement: nothing to agree deal by deal (PART-12). */}
              <p className="text-sm">
                <span className="font-medium text-accent-700">{t("referral.fixedPerWin", { amount: fixedAmount })}</span>
              </p>
              <p className="text-xs text-muted-foreground">{t("referral.fixedHint")}</p>
            </section>
          ) : (
          <section className="space-y-2 border-t border-border/60 px-5 py-4" aria-label={t("referral.title")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("referral.title")}</h3>
              {splitConfirmed ? <Badge tone="good">{t("referral.confirmed")}</Badge> : <Badge tone="warning">{t("referral.notAgreed")}</Badge>}
            </div>
            {splitConfirmed ? (
              <p className="flex flex-wrap items-center gap-1 text-sm">
                {/* Without a pool there is no sales side: the share stands alone. */}
                {split.salesResidualPct === null ? (
                  <span className="font-medium text-accent-700">{t("referral.partnerShare", { pct: split.partnerPct })}</span>
                ) : (
                  <>
                    {t("referral.pool", { pct: split.poolPct })} ={" "}
                    <span className="font-medium text-accent-700">{t("referral.partnerShare", { pct: split.partnerPct })}</span> +{" "}
                    {t("referral.salesShare", { pct: split.salesResidualPct })}
                    {/* Always beside the pool, agreed or not (Corwin): it changes the suggestion only. */}
                    <PoolSplitSetting split={poolSplit} poolPct={pool} />
                  </>
                )}
              </p>
            ) : pool > 0 ? (
              <p className="flex items-center gap-1 text-sm text-muted-foreground">
                {t("referral.pool", { pct: split.poolPct })}
                {/* Who it is shared between, the admin's pencil (PART-06). */}
                <PoolSplitSetting split={poolSplit} poolPct={pool} />
              </p>
            ) : null}
            {canConfirmSplit ? (
              <Popup label={splitConfirmed ? tp("changeSplit") : tp("agreeSplit")} variant="link" title={t("referral.title")} description={tp("splitHint")}>
                <ConfirmSplitForm
                  dealId={deal.id}
                  suggested={String(suggestedPct)}
                  max={partnerPctCeiling(pool)}
                  confirmed={splitConfirmed}
                  hasPayouts={hasPayouts}
                  // Without a pool the suggestion IS the standing rate, so a
                  // hint naming both would say the same number twice.
                  standingHint={pool > 0 ? standingHint : null}
                />
              </Popup>
            ) : null}
          </section>
          )}

          <section className="space-y-1.5 border-t border-border/60 px-5 py-4" aria-label={t("referral.period", { months: referralMonths })}>
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t("referral.period", { months: referralMonths })}
            </h3>
            {deal.referralRevenueStartedOn ? (
              <p className="text-xs text-muted-foreground">
                {t("referral.revenueSince", { date: formatDate(deal.referralRevenueStartedOn, locale) })}{" "}
                <span className="font-medium text-foreground">{referralPeriodEndDate ? formatDate(referralPeriodEndDate, locale) : null}</span>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">{t("referral.setStart", { months: referralMonths })}</p>
            )}
            {canConfirmSplit ? (
              <Popup
                label={deal.referralRevenueStartedOn ? tp("changeStart") : tp("setStart")}
                variant="link"
                title={tp("startTitle")}
                description={t("referral.setStart", { months: referralMonths })}
                dialogSize="sm"
              >
                <RevenueStartForm dealId={deal.id} value={deal.referralRevenueStartedOn ?? ""} saveLabel={tc("save")} />
              </Popup>
            ) : null}
          </section>

          <section className="space-y-3 border-t border-border/60 px-5 py-4" aria-label={t("payouts.title")}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("payouts.title")}</h3>
              {/* One figure per currency, never a sum across them — the same
                  shape the partner page renders (`getDealNetPaid`). */}
              <span className="flex flex-wrap gap-3 text-sm font-semibold tabular-nums">
                {netPaid.length === 0 ? (
                  <span>{formatCentimes(0n, paidIn)}</span>
                ) : (
                  netPaid.map((n) => (
                    <span key={n.currency} className={n.netCentimes < 0n ? "text-danger-600" : ""}>
                      {formatCentimes(n.netCentimes, n.currency)}
                    </span>
                  ))
                )}
              </span>
            </div>
            {payoutShare ? (
              <div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                  <span className={payoutShare.overPaid ? "bg-danger-500" : "bg-success-600"} style={{ width: `${Math.min(100, payoutShare.paidPct)}%` }} />
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t("payouts.paidOfExpected", {
                    paid: formatCentimes(paidInDealCurrency, paidIn),
                    expected: formatCentimes(expectedCommission ?? 0n, paidIn),
                  })}
                  {payoutShare.overPaid ? t("payouts.overpaidSuffix") : ""}
                </p>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">{fixedAmount ? t("payouts.fixedNotWon", { amount: fixedAmount }) : t("payouts.noExpected")}</p>
            )}
            {payouts.rows.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{t("payouts.empty")}.</span> {t("payouts.emptyHint")}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {payouts.rows.map((p) => {
                  const clawback = p.amountCentimes < 0n;
                  return (
                    <li key={p.id} className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                        {formatDate(p.paidOn, locale)}
                        {clawback ? <Badge tone="serious">{t("payouts.clawback")}</Badge> : null}
                        {isPastReferralPeriod(p.paidOn, referralPeriodEndDate) ? <Badge tone="warning">{t("payouts.pastPeriod")}</Badge> : null}
                      </span>
                      <span className={`tabular-nums ${clawback ? "text-danger-600" : ""}`}>{formatCentimes(p.amountCentimes, p.currency)}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            <Pager
              path={`/deals/${deal.id}`}
              param="po"
              page={payoutPage}
              pageSize={payoutPageSize}
              total={payouts.total}
              shown={payouts.rows.length}
            />
            {canConfirmSplit ? (
              <Popup label={tp("recordPayout")} title={tp("recordPayout")} description={tp("payoutHint", { currency: paidIn })}>
                <RecordPayoutForm dealId={deal.id} currency={paidIn} />
              </Popup>
            ) : null}
          </section>
        </>
      ) : null}
    </ReferralPartner>
  );
}
