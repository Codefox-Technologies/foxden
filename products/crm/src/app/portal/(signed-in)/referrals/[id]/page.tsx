import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ArrowLeft, CalendarRange, Percent, ReceiptText, Wallet } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { formatCentimes } from "@/common/money";
import { Badge, Pager, cx, formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { pageParam } from "@/lib/pager";
import { portalRungWords } from "@/lib/portal-rung-words";
import { requirePartner } from "@/lib/portal-session";
import { LADDER_RUNGS, NOT_PROCEEDING, ON_HOLD, rungIndex } from "@/modules/portal/ladder";
import { getPortalDealTerms, listPortalPayouts, type PortalPayoutLine } from "@/modules/portal/money";
import { getReferral } from "@/modules/portal/repository";
import { commissionTerms, portalWindow } from "@/modules/portal/window";
import styles from "../../../portal.module.css";
import { Journey, Section, Strip, journeySteps } from "../../_parts";

export const metadata = { title: "Referral" };

const PAYOUTS_PAGE = 12;

/** What one currency's ledger comes to, kept apart from every other currency's. */
interface CurrencyTotal {
  currency: string;
  paid: bigint;
  /** Held positive, because it is read as a quantity rather than a subtraction. */
  clawedBack: bigint;
  net: bigint;
}

/**
 * The payout lines, added up per currency and never across: we hold no
 * exchange rates, so a single total would be a number we invented and the
 * partner could hold us to.
 */
function totalsByCurrency(lines: PortalPayoutLine[]): CurrencyTotal[] {
  const byCurrency = new Map<string, CurrencyTotal>();
  for (const line of lines) {
    const amount = BigInt(line.amountCentimes);
    const row = byCurrency.get(line.currency) ?? { currency: line.currency, paid: 0n, clawedBack: 0n, net: 0n };
    if (amount < 0n) row.clawedBack += -amount;
    else row.paid += amount;
    row.net += amount;
    byCurrency.set(line.currency, row);
  }
  return [...byCurrency.values()].sort((a, b) => (b.net > a.net ? 1 : -1));
}

/**
 * One referral, in full (PRD P-6), laid out like the CRM's record pages: a
 * header card with the four-step journey at its foot, a strip of four numbers
 * (value, share, paid, window), then the payments and every dated step.
 *
 * The id in the URL is a second predicate, never the lookup: `getReferral`
 * resolves it inside a list already scoped to the session's partner, and every
 * follow-up read (terms, window, payouts) re-scopes to the same partner rather
 * than trusting the deal id this page just learned. Someone else's referral is a
 * 404, not a 403: a 403 confirms the record exists, which is itself the leak.
 */
export default async function PortalReferralDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePartner();
  const [t, { id }, sp, words] = await Promise.all([
    getTranslations("portal"),
    params,
    searchParams,
    portalRungWords(db),
  ]);
  const referral = await getReferral(db, session.partnerId, id);
  if (!referral) notFound();

  const [terms, payouts, commission] = await Promise.all([
    referral.dealId ? getPortalDealTerms(db, session.partnerId, referral.dealId) : null,
    referral.dealId ? listPortalPayouts(db, session.partnerId, { dealId: referral.dealId }) : [],
    commissionTerms(db),
  ]);
  // Derived from THIS deal's own revenue-start date rather than looked up in
  // `listPortalWindows`, which excludes lost deals: a dead referral must not be
  // told its commission is about to begin.
  const window = terms ? portalWindow(terms.revenueStartedOn, commission.months, commission.days) : null;
  const ended = referral.stage === NOT_PROCEEDING;
  const position = rungIndex(referral.stage);

  // Totals cover the whole ledger, not the page of it being shown.
  const totals = totalsByCurrency(payouts);
  const [topTotal, ...otherTotals] = totals;
  const payoutPage = pageParam(sp.po);
  const shownPayouts = payouts.slice((payoutPage - 1) * PAYOUTS_PAGE, payoutPage * PAYOUTS_PAGE);

  const phaseWord = (p: string) => t(`phases.${p}`);
  const rungWord = (s: string) => t(`rungs.${s}`);
  const steps = journeySteps(referral, words, rungWord);
  const title = referral.companyName ?? referral.personName;
  const statusTone = ended ? "neutral" : referral.stage === "won" ? "good" : referral.stage === ON_HOLD ? "warning" : "accent";
  const statusWord = ended || referral.stage === "won" ? phaseWord(referral.stage) : referral.stage === ON_HOLD ? rungWord(ON_HOLD) : t("views.open");

  const windowValue = ended
    ? { value: t("window.none"), hint: t("windowNotProceeding") }
    : window === null || window.state === "not_started"
      ? { value: t("window.notStarted"), hint: t("windowNotStarted") }
      : window.state === "ended"
        ? { value: t("window.ended"), hint: t("windowEnded", { date: formatDate(window.endsOn) }) }
        : {
            value: t("windowRunning", { date: formatDate(window.endsOn) }),
            hint: t("daysLeft", { days: window.daysRemaining ?? 0 }),
          };

  return (
    <div className="space-y-6">
      <Link href="/portal/referrals" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        {t("backToReferrals")}
      </Link>

      <section className="fx-card overflow-hidden" data-referral-header>
        <div className={styles.band} aria-hidden />
        <div className="px-5 pb-5 sm:px-6">
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-end sm:gap-4">
            <div className={styles.face}>
              <Avatar name={title} size="xl" />
            </div>
            <div className="min-w-0 pb-0.5">
              {/* On a phone the name keeps one line, the full name on hover, so the
                  header is the height its outline is (Corwin): a company
                  name that wrapped there pushed everything under it down. */}
              <div className="flex flex-wrap items-center gap-2 max-sm:flex-nowrap">
                <h1 className="min-w-0 text-2xl font-semibold tracking-tight text-balance max-sm:truncate" title={title}>{title}</h1>
                <Badge tone={statusTone} className="shrink-0">{statusWord}</Badge>
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {referral.companyName ? `${referral.personName} · ` : ""}
                {t("introducedOn", { date: formatDate(referral.introducedOn) })}
              </p>
            </div>
          </div>
          <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {referral.ownerName ? (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">{t("yourContact")}</dt>
                <dd className="font-medium">{referral.ownerName}</dd>
              </div>
            ) : null}
            {referral.expectedDecisionOn ? (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">{t("decisionExpected")}</dt>
                <dd className="font-medium">{formatDate(referral.expectedDecisionOn)}</dd>
              </div>
            ) : null}
            {ended && referral.endedOn ? (
              <div className="flex gap-1.5">
                <dt className="text-muted-foreground">{t("columns.ended")}</dt>
                <dd className="font-medium">{formatDate(referral.endedOn)}</dd>
              </div>
            ) : null}
          </dl>
        </div>
        <div className="border-t border-border bg-[var(--fx-surface)] px-5 py-5 sm:px-6">
          <h2 className="mb-4 text-sm font-semibold">{t("whereItIs")}</h2>
          <Journey label={t("whereItIs")} steps={steps} phaseWord={phaseWord} />
        </div>
      </section>

      <Strip
        label={t("yourTerms")}
        items={[
          {
            key: "value",
            icon: ReceiptText,
            label: t("dealValue"),
            value: terms?.value ? formatCentimes(terms.value.amountCentimes, terms.value.currency) : ended ? "—" : t("notYet"),
            hint: terms?.value || ended ? null : t("valueLater"),
          },
          {
            key: "share",
            icon: Percent,
            label: t("agreedShare"),
            // Unconfirmed is a state, not 0%; and numeric(5,2) reads "5", not "5.00".
            // A fixed amount per won deal reads as that amount (PART-12).
            value: terms?.percentage.agreed
              ? "fixed" in terms.percentage
                ? t("fixedPerWin", { amount: formatCentimes(terms.percentage.fixed.amountCentimes, terms.percentage.fixed.currency) })
                : `${Number(terms.percentage.pct)}%`
              : ended && !terms ? "—" : t("notYetAgreed"),
          },
          {
            key: "paid",
            icon: Wallet,
            label: t("tiles.paidToYou"),
            value: topTotal ? formatCentimes(topTotal.net, topTotal.currency) : t("tiles.nothingPaidYet"),
            hint: otherTotals.length > 0 ? otherTotals.map((r) => formatCentimes(r.net, r.currency)).join(" · ") : null,
          },
          { key: "window", icon: CalendarRange, label: t("commissionWindow"), value: windowValue.value, hint: windowValue.hint },
        ]}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <Section id="payments" title={t("payments")}>
            {payouts.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted-foreground">{t("noPayments")}</p>
            ) : (
              <>
                <ul className="divide-y divide-border">
                  {shownPayouts.map((line) => (
                    <li key={line.id} className="flex items-center justify-between gap-4 px-5 py-3">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{formatDate(line.paidOn)}</span>
                        <span className="block truncate text-xs text-muted-foreground">{line.reference ?? "—"}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2">
                        {/* A clawback is its own dated negative line, never netted silently. */}
                        {line.clawback ? <Badge tone="warning">{t("clawback")}</Badge> : null}
                        <span className={cx("text-sm font-semibold tabular-nums", line.clawback && "text-danger-700")}>
                          {formatCentimes(line.amountCentimes, line.currency)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                <dl className="space-y-1 border-t border-border bg-[var(--fx-surface-tint)] px-5 py-3">
                  {totals.map((row) => (
                    <div key={row.currency} className="flex items-baseline justify-between gap-4 text-sm">
                      <dt className="text-muted-foreground">
                        {t("netPaid")}
                        {row.clawedBack > 0n ? (
                          <span className="ms-1 text-xs">
                            {t("netOf", {
                              paid: formatCentimes(row.paid.toString(), row.currency),
                              back: formatCentimes(row.clawedBack.toString(), row.currency),
                            })}
                          </span>
                        ) : null}
                      </dt>
                      <dd className="font-semibold tabular-nums">{formatCentimes(row.net, row.currency)}</dd>
                    </div>
                  ))}
                </dl>
                <div className="px-5">
                  <Pager path={`/portal/referrals/${referral.id}`} param="po" page={payoutPage} pageSize={PAYOUTS_PAGE} total={payouts.length} shown={shownPayouts.length} />
                </div>
              </>
            )}
          </Section>
          <Section title={t("howTitle")}>
            <p className="px-5 py-4 text-sm leading-relaxed text-muted-foreground">{t("termsNote", commission)}</p>
          </Section>
        </div>

        <div className="min-w-0">
          <Section title={t("everyStep")}>
            {/* The nine rungs Fennec records, with the dates it has. Every rung at
                or below the current one has been passed, dated or not: a blank
                date is honest, a guessed one is not. */}
            <ol className="px-5 py-3">
              {LADDER_RUNGS.map((rung, index) => {
                // A rung we hold a date for was reached, ended referral or not.
                const reached = (position !== null && index <= position) || Boolean(referral.reachedOn[rung]);
                const current = !ended && index === position;
                const label = (current && referral.stageName) || (words[rung] ?? rungWord(rung));
                return (
                  <li key={rung} aria-current={current ? "step" : undefined} className="flex items-center justify-between gap-4 py-1.5 text-sm">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden
                        className={cx(
                          "size-2.5 shrink-0 rounded-full",
                          reached ? "bg-[var(--fx-accent)]" : "border border-border",
                          current && "ring-4 ring-[var(--fx-accent-soft)]",
                        )}
                      />
                      <span className={cx("truncate", reached ? "font-medium" : "text-muted-foreground")}>{label}</span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {referral.reachedOn[rung] ? formatDate(referral.reachedOn[rung]) : null}
                    </span>
                  </li>
                );
              })}
              {ended || referral.stage === ON_HOLD ? (
                <li aria-current="step" className="flex items-center justify-between gap-4 border-t border-border py-1.5 pt-2.5 text-sm">
                  <span className="flex items-center gap-2.5">
                    <span aria-hidden className={cx("size-2.5 rounded-full", ended ? "bg-[var(--fx-danger)]" : "bg-[var(--fx-warn)]")} />
                    <span className="font-medium">{rungWord(ended ? NOT_PROCEEDING : ON_HOLD)}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{referral.endedOn ? formatDate(referral.endedOn) : null}</span>
                </li>
              ) : null}
            </ol>
          </Section>
        </div>
      </div>
    </div>
  );
}
