import { getTranslations } from "next-intl/server";
import { Download, FileCheck2, FileClock } from "lucide-react";
import { Avatar } from "@brand/react/Avatar";
import { formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { requirePartner } from "@/lib/portal-session";
import { getPortalPartnerTerms } from "@/modules/portal/repository";
import styles from "../../portal.module.css";
import { Section } from "../_parts";
import { ChangePasswordForm } from "./change-password-form";

export const metadata = { title: "Account" };

/**
 * Account (PRD P-6, redesigned 13 October): who they are, their agreement, the
 * partnership as we recorded it, and the one thing they can change.
 *
 * The agreement comes first because it is the paperwork a partner most often
 * comes looking for: signed or not, and their signed copy to download where we
 * hold one (`/portal/agreement`, scoped to the session's partner). Signing is
 * not done here: the agreement is sent to them by email, and the screen says so
 * rather than offering a button that leads nowhere.
 *
 * The terms are read-only on purpose: they are our record of a commercial
 * agreement, and a portal that let one side edit it would turn a disagreement
 * into a data-integrity problem. `partnershipNature` is free text Bastian typed,
 * shown verbatim and never parsed.
 */
export default async function PortalAccountPage() {
  const session = await requirePartner();
  const [t, terms] = await Promise.all([getTranslations("portal"), getPortalPartnerTerms(db, session.partnerId)]);
  const signed = terms?.agreementSigned ?? false;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="fx-card overflow-hidden">
        <div className={styles.band} aria-hidden />
        <div className="flex flex-col items-start gap-3 px-5 pb-5 sm:flex-row sm:items-end sm:gap-4 sm:px-6">
          <div className={styles.face}>
            <Avatar name={session.name} size="xl" />
          </div>
          <div className="min-w-0 pb-0.5">
            <h1 className="text-2xl font-semibold tracking-tight text-balance">{session.name}</h1>
            <p className="mt-0.5 text-sm break-all text-muted-foreground">{session.email}</p>
          </div>
        </div>
        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground sm:px-6">{t("detailsChangeNote")}</p>
      </section>

      <Section id="agreement" title={t("agreementTitle")}>
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex min-w-0 items-start gap-3">
            {signed ? (
              <FileCheck2 className="mt-0.5 size-5 shrink-0 text-[var(--fx-success)]" aria-hidden />
            ) : (
              <FileClock className="mt-0.5 size-5 shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
            )}
            <div className="min-w-0">
              <p className="text-sm font-medium">
                {signed
                  ? terms?.agreementSignedAt
                    ? t("agreementSignedOn", { date: formatDate(terms.agreementSignedAt) })
                    : t("agreementSignedUndated")
                  : t("agreementNotSigned")}
              </p>
              {/* A file's name keeps one line, the whole of it on hover: a long one
                  ran to two on a phone and moved every card under it (Corwin). */}
              {signed && terms?.agreementFileName ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground" title={terms.agreementFileName}>
                  {terms.agreementFileName}
                </p>
              ) : (
                <p className="mt-0.5 text-xs text-muted-foreground">{signed ? t("agreementNoFile") : t("agreementNotSignedHint")}</p>
              )}
            </div>
          </div>
          {terms?.agreementFileName ? (
            // A plain link, not next/link: it is a file download, not a page.
            <a
              href="/portal/agreement"
              className="fx-press inline-flex h-9 items-center gap-2 rounded-[var(--fx-radius)] border border-border px-3.5 text-sm font-medium hover:bg-[var(--fx-surface-tint)]"
            >
              <Download className="size-4" aria-hidden />
              {t("downloadAgreement")}
            </a>
          ) : null}
        </div>
      </Section>

      <Section title={t("partnershipTitle")}>
        {terms ? (
          <dl className="divide-y divide-border/60 px-5 py-1.5">
            {[
              [t("partnerName"), terms.name],
              [t("partnershipSince"), formatDate(terms.since)],
            ].map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-4 py-2.5">
                <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
                <dd className="min-w-0 text-right text-sm font-medium">{value}</dd>
              </div>
            ))}
            {terms.partnershipNature ? (
              <div className="py-2.5">
                <dt className="text-xs text-muted-foreground">{t("partnershipNature")}</dt>
                <dd className="mt-1 text-sm whitespace-pre-line">{terms.partnershipNature}</dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <p className="px-5 py-4 text-sm text-muted-foreground">{t("termsNotRecorded")}</p>
        )}
        <p className="border-t border-border px-5 py-3 text-xs leading-relaxed text-muted-foreground">{t("termsReadOnly")}</p>
      </Section>

      <Section title={t("changePassword")}>
        <div className="max-w-md px-5 py-4">
          <ChangePasswordForm />
        </div>
      </Section>
    </div>
  );
}
