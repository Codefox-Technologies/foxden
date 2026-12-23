import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ArrowRight, CalendarClock, CircleCheck, Hourglass, Users, Wallet } from "lucide-react";
import { formatCentimes } from "@/common/money";
import { LinkButton, cx, formatDate } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { db } from "@/db/client";
import { portalRungWords } from "@/lib/portal-rung-words";
import { requirePartner } from "@/lib/portal-session";
import { REFERRAL_PHASES } from "@/modules/portal/ladder";
import { partnerIntakeEnabled } from "@/modules/portal/intake";
import { hasAgreedShare, getPortalNetPaid } from "@/modules/portal/money";
import { portalNextStep } from "@/modules/portal/next-step";
import { getPortalPartnerTerms, listReferrals, summariseReferrals } from "@/modules/portal/repository";
import { closingSoon, commissionTerms, listPortalWindows } from "@/modules/portal/window";
import styles from "../portal.module.css";
import { Section, Strip } from "./_parts";
import { ReferralRows } from "./_referral-rows";

export const metadata = { title: "Home" };

const LATEST = 5;

/**
 * Home (PRD P-6, redesigned 13 October).
 *
 * A partner visits now and then, often from a phone, with three questions: how
 * are my referrals doing, what have I been paid, and what should I do next. The
 * screen answers them in that order of reading: the next step in focus beside
 * the greeting, four numbers, the four-step journey with how many referrals sit
 * at each step, and the latest few.
 *
 * Every number comes from a read already scoped to the session's partner, and
 * a test record is left out of every one of them. This file never sees a partner
 * id from the request.
 */
export default async function PortalHomePage() {
  const session = await requirePartner();
  const [t, referrals, netPaid, windows, canUpload, words, terms, partner, shareAgreed] = await Promise.all([
    getTranslations("portal"),
    listReferrals(db, session.partnerId),
    getPortalNetPaid(db, session.partnerId),
    listPortalWindows(db, session.partnerId),
    partnerIntakeEnabled(db),
    portalRungWords(db),
    commissionTerms(db),
    getPortalPartnerTerms(db, session.partnerId),
    hasAgreedShare(db, session.partnerId),
  ]);
  const summary = summariseReferrals(referrals, terms.stalledDays);
  const closing = closingSoon(windows);
  const next = portalNextStep({
    agreementSigned: partner?.agreementSigned ?? false,
    closingSoon: closing.length,
    stalled: summary.stalled,
    canUpload,
    referrals: referrals.length,
  });

  // Largest first, so the tile's one big figure is the one worth being big.
  // Never summed across currencies: we hold no exchange rates.
  const [topPaid, ...otherPaid] = [...netPaid].sort((a, b) =>
    BigInt(b.netCentimes) > BigInt(a.netCentimes) ? 1 : -1,
  );

  const focus = {
    agreement: { title: t("next.agreementTitle"), body: t("next.agreementBody"), href: "/portal/account#agreement", action: t("next.agreementAction") },
    closing: { title: t("next.closingTitle", { count: closing.length, days: terms.days }), body: t("next.closingBody"), href: "#closing", action: t("next.seeWhich") },
    stalled: { title: t("next.stalledTitle", { count: summary.stalled, days: terms.stalledDays }), body: t("next.stalledBody"), href: "/portal/referrals?status=stalled", action: t("next.seeWhich") },
    refer: { title: t(next.kind === "refer" && next.first ? "next.referFirstTitle" : "next.referTitle"), body: t("next.referBody"), href: "/portal/leads/new", action: t("navUploadLead") },
    nothing: { title: t(next.kind === "nothing" && next.first ? "next.firstTitle" : "next.nothingTitle"), body: t("next.nothingBody"), href: null, action: null },
  }[next.kind];

  const phaseWord = (p: string) => t(`phases.${p}`);
  const first = session.name.split(" ")[0] || session.name;

  // How a share is paid, and the way to send one: beside the referrals, and
  // beside the empty card for a partner who has not made one yet.
  const how = (
    <Section title={t("howTitle")}>
      <p className="px-5 py-4 text-sm leading-relaxed text-muted-foreground">{shareAgreed ? t("howBody", terms) : t("howNoneAgreed")}</p>
      {canUpload ? (
        <div className="border-t border-border px-5 py-3">
          <LinkButton href="/portal/leads/new" size="sm">
            {t("navUploadLead")}
          </LinkButton>
        </div>
      ) : null}
    </Section>
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section className={cx("fx-card flex flex-col justify-end p-6 sm:p-7", styles.hello)}>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{session.partnerName}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.03em] text-balance">{t("greeting", { name: first })}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t("overviewIntro")}</p>
        </section>
        <section
          aria-label={t("next.label")}
          className="fx-card flex flex-col border-[var(--fx-accent-fill)] bg-[var(--fx-accent-fill)] p-6 text-[var(--fx-accent-fill-ink)]"
          data-next-step={next.kind}
        >
          <p className="text-xs font-medium tracking-wide uppercase opacity-80">{t("next.label")}</p>
          <h2 className="mt-2 text-lg leading-snug font-semibold text-balance">{focus.title}</h2>
          <p className="mt-1.5 text-sm opacity-90">{focus.body}</p>
          {focus.href && focus.action ? (
            <Link
              href={focus.href}
              className="fx-press mt-4 inline-flex h-9 w-fit items-center gap-2 rounded-[var(--fx-radius)] bg-[var(--fx-accent-fill-ink)] px-3.5 text-sm font-semibold text-[var(--fx-accent-fill)]"
            >
              {focus.action}
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          ) : null}
        </section>
      </div>

      {referrals.length === 0 ? (
        // A new partner: the referrals card says what will show here, and how a
        // share is paid stays beside it. The step in focus above carries the
        // one thing to do.
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Section title={t("journeyTitle")} className="self-start">
            <EmptyState bare headingLevel={3} icon={Users} title={t("noReferralsYet")} hint={t("noReferralsHint")} />
          </Section>
          <div className="min-w-0">{how}</div>
        </div>
      ) : (
        <>
          <Strip
            label={t("next.numbersLabel")}
            items={[
              { key: "open", icon: Hourglass, label: t("tiles.inProgress"), value: summary.open, href: "/portal/referrals?status=open" },
              { key: "won", icon: CircleCheck, label: t("tiles.won"), value: summary.won, href: "/portal/referrals?status=won" },
              {
                key: "paid",
                icon: Wallet,
                label: t("tiles.paidToYou"),
                // "Nothing yet" rather than "0 USD": no payout means no currency
                // either, and naming one would be an invention.
                value: topPaid ? formatCentimes(topPaid.netCentimes, topPaid.currency) : t("tiles.nothingPaidYet"),
                hint: otherPaid.length > 0 ? otherPaid.map((n) => formatCentimes(n.netCentimes, n.currency)).join(" · ") : t("tiles.paidToYouDetail"),
                href: "/portal/earnings",
              },
              {
                key: "closing",
                icon: CalendarClock,
                label: t("tiles.windowsClosing"),
                value: closing.length,
                hint: t("tiles.windowsClosingDetail", { days: terms.days }),
                href: closing.length > 0 ? "#closing" : undefined,
              },
            ]}
          />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 space-y-6">
              <Section title={t("journeyTitle")} aside={t("journeyNote")}>
                <ol className={cx(styles.journey, "px-5 py-5")}>
                  {REFERRAL_PHASES.map((phase, i) => {
                    const count = summary.byPhase[phase];
                    return (
                      <li key={phase} className={styles.step} data-state={count > 0 ? (phase === "won" ? "won" : "done") : "upcoming"} data-line={i > 0 ? "solid" : undefined}>
                        <Link href={`/portal/referrals?phase=${phase}`} className={styles.stepLink}>
                          <span className={styles.marker} aria-hidden>{i + 1}</span>
                          <div className={styles.stepLabel}>{phaseWord(phase)}</div>
                          <div className={styles.stepCount}>{count}</div>
                        </Link>
                      </li>
                    );
                  })}
                </ol>
                {summary.notProceeding > 0 || summary.onHold > 0 ? (
                  <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border px-5 py-3 text-sm text-muted-foreground">
                    {summary.onHold > 0 ? (
                      <Link href="/portal/referrals?stage=on_hold" className="hover:text-foreground">
                        {t("rungs.on_hold")} <span className="font-medium text-foreground tabular-nums">{summary.onHold}</span>
                      </Link>
                    ) : null}
                    {summary.notProceeding > 0 ? (
                      <Link href="/portal/referrals?status=not_proceeding" className="hover:text-foreground">
                        {t("phases.not_proceeding")} <span className="font-medium text-foreground tabular-nums">{summary.notProceeding}</span>
                      </Link>
                    ) : null}
                  </div>
                ) : null}
              </Section>

              <Section
                title={t("latestTitle")}
                aside={
                  <Link href="/portal/referrals" className="font-medium text-[var(--fx-accent-ink)] hover:underline">
                    {t("seeAll", { count: referrals.length })}
                  </Link>
                }
              >
                <ReferralRows rows={referrals.slice(0, LATEST)} words={words} t={t} stalledDays={terms.stalledDays} />
              </Section>
            </div>

            <div className="min-w-0 space-y-6">
              {closing.length > 0 ? (
                <Section id="closing" title={t("closingTitle")}>
                  <p className="border-b border-border px-5 py-3 text-xs leading-relaxed text-muted-foreground">
                    {t("closingSubtitle", terms)}
                  </p>
                  <ul className="divide-y divide-border">
                    {closing.map((row) => (
                      <li key={row.dealId}>
                        <Link href={`/portal/referrals/${row.dealId}`} className="flex items-baseline justify-between gap-4 px-5 py-3 hover:bg-[var(--fx-surface-tint)]">
                          <span className="min-w-0 truncate text-sm font-medium">{row.companyName ?? row.dealTitle}</span>
                          <span className="shrink-0 text-right text-xs text-muted-foreground">
                            {t("closingOn", { date: formatDate(row.window.endsOn) })}
                            <span className="block font-medium text-[var(--fx-accent-ink)] tabular-nums">
                              {t("daysLeft", { days: row.window.daysRemaining ?? 0 })}
                            </span>
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Section>
              ) : null}
              {how}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
