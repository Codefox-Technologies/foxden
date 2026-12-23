import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CalendarCheck, Undo2, Wallet } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { formatCentimes } from "@/common/money";
import { Badge, Pager, cx, formatDate } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@brand/react/ViewSwitch";
import { db } from "@/db/client";
import { pageParam } from "@/lib/pager";
import { requirePartner } from "@/lib/portal-session";
import { referralPhase } from "@/modules/portal/ladder";
import { hasAgreedShare, getPortalNetPaid, listPortalPayouts, listPortalShares, type PortalShare } from "@/modules/portal/money";
import { commissionTerms } from "@/modules/portal/window";
import { PageHeading } from "../_heading";
import { Section, Strip } from "../_parts";

export const metadata = { title: "Earnings" };

const LEDGER_PAGE = 15;

/**
 * Earnings (the portal redesign of 13 October): what has been paid, and what
 * each referral that became a deal is worth to the partner.
 *
 * What it will not show is what is "owed". Fennec tracks no invoices and no
 * collections, so any owed figure would be a guess, and a guess on a partner's
 * own screen reads as a commitment (P-4). The partner asked "what am I owed?"
 * and gets the honest answer instead: the share agreed on each deal, its value,
 * the window it pays in, and what has actually been paid on it, with the rule
 * that turns those into money written out beside them.
 *
 * Every amount is per currency and never added across currencies. Every read
 * is scoped to the session's partner, and payouts on a test record are left out.
 */
export default async function PortalEarningsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePartner();
  const [t, tw, sp, terms] = await Promise.all([getTranslations("portal"), getTranslations("common.views"), searchParams, commissionTerms(db)]);
  const [netPaid, lines, shares, shareAgreed] = await Promise.all([
    getPortalNetPaid(db, session.partnerId),
    listPortalPayouts(db, session.partnerId),
    listPortalShares(db, session.partnerId, terms.months),
    hasAgreedShare(db, session.partnerId),
  ]);

  const [topPaid, ...otherPaid] = [...netPaid].sort((a, b) => (BigInt(b.netCentimes) > BigInt(a.netCentimes) ? 1 : -1));
  // Clawed back, per currency, as a quantity: shown apart rather than only netted.
  const clawed = new Map<string, bigint>();
  for (const line of lines) if (line.clawback) clawed.set(line.currency, (clawed.get(line.currency) ?? 0n) - BigInt(line.amountCentimes));
  const lastPaid = lines.find((l) => !l.clawback);
  const page = pageParam(sp.page);
  const shown = lines.slice((page - 1) * LEDGER_PAGE, page * LEDGER_PAGE);
  // A payout opens its referral; the referral is keyed by its lead id where it began as one.
  const referralOf = new Map(shares.map((s) => [s.dealId, s]));

  const windowWords = (s: PortalShare) =>
    s.stage === "not_proceeding"
      ? t("window.none")
      : s.window.state === "not_started"
        ? t("window.notStarted")
        : s.window.state === "ended"
          ? t("windowEnded", { date: formatDate(s.window.endsOn) })
          : t("windowRunning", { date: formatDate(s.window.endsOn) });

  return (
    <div className="space-y-6">
      <PageHeading title={t("earningsTitle")} subtitle={t("earningsSubtitle")} />

      <Strip
        label={t("earningsTitle")}
        items={[
          {
            key: "paid",
            icon: Wallet,
            label: t("tiles.paidToYou"),
            value: topPaid ? formatCentimes(topPaid.netCentimes, topPaid.currency) : t("tiles.nothingPaidYet"),
            hint: otherPaid.length > 0 ? otherPaid.map((n) => formatCentimes(n.netCentimes, n.currency)).join(" · ") : t("tiles.paidToYouDetail"),
          },
          {
            key: "clawed",
            icon: Undo2,
            label: t("clawedBack"),
            value: clawed.size > 0 ? [...clawed].map(([c, v]) => formatCentimes(v.toString(), c)).join(" · ") : t("noneWord"),
          },
          {
            key: "last",
            icon: CalendarCheck,
            label: t("lastPayment"),
            value: lastPaid ? formatDate(lastPaid.paidOn) : t("notYet"),
            hint: lastPaid ? formatCentimes(lastPaid.amountCentimes, lastPaid.currency) : null,
          },
        ]}
      />

      <Section title={t("sharesTitle")} aside={shares.length > 0 ? t("sharesCount", { count: shares.length }) : null}>
        {shares.length === 0 ? (
          <EmptyState bare headingLevel={3} icon={Wallet} title={t("sharesEmptyTitle")} hint={t("sharesEmpty")} />
        ) : (
          <ul className="divide-y divide-border">
            {shares.map((s) => {
              const who = s.companyName ?? s.personName;
              return (
                <li key={s.dealId}>
                  <Link
                    href={`/portal/referrals/${s.referralId}`}
                    className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-5 py-3.5 transition-colors hover:bg-[var(--fx-surface-tint)] md:grid-cols-[auto_minmax(0,1.3fr)_repeat(4,minmax(0,1fr))]"
                  >
                    <Avatar name={who} size="md" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold">{who}</span>
                      <span className="block truncate text-xs text-muted-foreground">{t(`phases.${referralPhase(s.stage)}`)}</span>
                    </span>
                    <dl className="col-span-2 grid grid-cols-2 gap-x-4 gap-y-2 md:col-span-4 md:grid-cols-4">
                      {[
                        [t("dealValue"), s.value ? formatCentimes(s.value.amountCentimes, s.value.currency) : t("notYet")],
                        [
                          t("agreedShare"),
                          !s.percentage.agreed
                            ? t("notYetAgreed")
                            : "fixed" in s.percentage
                              ? t("fixedPerWin", { amount: formatCentimes(s.percentage.fixed.amountCentimes, s.percentage.fixed.currency) })
                              : `${Number(s.percentage.pct)}%`,
                        ],
                        [t("commissionWindow"), windowWords(s)],
                        [t("paidOnThis"), s.paid.length > 0 ? s.paid.map((p) => formatCentimes(p.netCentimes, p.currency)).join(" · ") : t("tiles.nothingPaidYet")],
                      ].map(([label, value]) => (
                        <div key={label} className="min-w-0">
                          <dt className="text-xs text-muted-foreground">{label}</dt>
                          <dd className="truncate text-sm font-medium tabular-nums">{value}</dd>
                        </div>
                      ))}
                    </dl>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* The ledger by default, with the same page of payments as a timeline beside it (`fennec.portal-payments.view`). */}
        <ViewFrame storageKey="fennec.portal-payments.view" defaultView="table">
        <Section
          id="payments"
          title={t("payments")}
          aside={
            lines.length > 0 ? (
              <span className="flex items-center gap-3">
                {t("paymentsCount", { count: lines.length })}
                <ViewSwitch words={{ view: tw("view"), table: tw("table"), timeline: tw("timeline") }} />
              </span>
            ) : null
          }
          className="min-w-0 self-start"
        >
          {lines.length === 0 ? (
            <p className="px-5 py-4 text-sm text-muted-foreground">{t("noPaymentsYet")}</p>
          ) : (
            <>
              <ViewPane view="table">
              <ul className="divide-y divide-border">
                {shown.map((line) => {
                  const share = referralOf.get(line.dealId);
                  return (
                    <li key={line.id} className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">
                          {share ? (
                            <Link href={`/portal/referrals/${share.referralId}`} className="hover:underline">
                              {share.companyName ?? share.personName}
                            </Link>
                          ) : (
                            line.dealTitle
                          )}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {formatDate(line.paidOn)}
                          {line.reference ? ` · ${line.reference}` : ""}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {line.clawback ? <Badge tone="warning">{t("clawback")}</Badge> : null}
                        <span className={cx("text-sm font-semibold tabular-nums", line.clawback && "text-danger-700")}>
                          {formatCentimes(line.amountCentimes, line.currency)}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
              </ViewPane>
              <ViewPane view="timeline">
                {/* Newest paid first, as the ledger lists them. A paid-on is a plain date, so its days are read in UTC as the ledger's date is. */}
                <div className="px-5 py-4">
                  <ReaderTimeline
                    order="descending"
                    groupBy="day"
                    timeZone="UTC"
                    timeFormat="date"
                    aria-label={t("payments")}
                    words={{ today: tw("today"), yesterday: tw("yesterday") }}
                    events={shown.map((line) => {
                      const share = referralOf.get(line.dealId);
                      return {
                        key: line.id,
                        at: line.paidOn,
                        when: formatDate(line.paidOn),
                        tone: line.clawback ? "danger" : "neutral",
                        title: share ? (
                          <Link href={`/portal/referrals/${share.referralId}`} className="hover:underline">
                            {share.companyName ?? share.personName}
                          </Link>
                        ) : (
                          line.dealTitle
                        ),
                        children: (
                          <span className="flex flex-wrap items-center gap-2 text-sm">
                            <span className={cx("font-semibold tabular-nums", line.clawback && "text-danger-700")}>
                              {formatCentimes(line.amountCentimes, line.currency)}
                            </span>
                            {line.clawback ? <Badge tone="warning">{t("clawback")}</Badge> : null}
                            {line.reference ? <span className="text-xs text-muted-foreground">{line.reference}</span> : null}
                          </span>
                        ),
                      };
                    })}
                  />
                </div>
              </ViewPane>
              <div className="px-5">
                <Pager path="/portal/earnings" param="page" page={page} pageSize={LEDGER_PAGE} total={lines.length} shown={shown.length} />
              </div>
            </>
          )}
        </Section>
        </ViewFrame>
        <Section title={t("howTitle")} className="self-start">
          <p className="px-5 py-4 text-sm leading-relaxed text-muted-foreground">{shareAgreed ? t("termsNote", terms) : t("howNoneAgreed")}</p>
          <p className="border-t border-border px-5 py-3 text-xs leading-relaxed text-muted-foreground">{t("earningsNote")}</p>
        </Section>
      </div>
    </div>
  );
}
