import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Check } from "lucide-react";
import { LinkButton, formatDate } from "@/components/ui";
import { db } from "@/db/client";
import { requirePartner } from "@/lib/portal-session";
import { partnerIntake } from "@/modules/portal/intake";
import { PageHeading } from "../../_heading";
import { Section } from "../../_parts";
import { FramedForm } from "./framed-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("portal"))("uploadTitle") };
}

/**
 * The form is Pampas', framed: this instance must be on the form's Allowed origins list, or the frame
 * refuses to render. The token is minted here, server side, from the session, never from a query parameter
 * the partner could edit (`intake-token.ts`).
 */
export default async function PortalNewLeadPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await requirePartner();
  const params = await searchParams;
  const [t, intake] = await Promise.all([
    getTranslations("portal"),
    partnerIntake(db, session),
  ]);

  // Null: this instance has not configured a form.
  if (!intake) notFound();

  // The same clock the first-response task will carry, so the promise here and the deadline there are one
  // number.
  const { src, dueAt } = intake;

  // The receipt: the form redirects here on submit. It is one string and never says what Fennec did with the
  // submission: anything else would let anybody with a portal login read our pipeline, one company at a
  // time. `name` and `company` are the partner's own words from the query string: they decide nothing, and
  // are clamped and escaped.
  const one = (v: string | string[] | undefined) =>
    (Array.isArray(v) ? v[0] : v)?.slice(0, 120) ?? "";
  if (params.sent) {
    return (
      <div className="mx-auto max-w-xl">
        <section className="fx-card p-6 text-center sm:p-8" role="status">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-[var(--fx-accent-ink)]">
            <Check className="size-6" aria-hidden />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-[-0.03em] text-balance">{t("receiptTitle")}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("receiptBody", {
              name: one(params.name) || t("uploadTitle"),
              company: one(params.company),
              date: formatDate(dueAt),
            })}
          </p>
          <LinkButton href="/portal/referrals" variant="primary" className="mt-6">
            {t("receiptLink")}
          </LinkButton>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeading title={t("uploadTitle")} subtitle={t("uploadSubtitle")} />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="fx-card overflow-hidden p-0">
          <FramedForm src={src} title={t("uploadTitle")} notShowing={t("uploadNotShowing")} openInNewTab={t("uploadOpenInNewTab")} />
        </section>
        <Section title={t("howNextTitle")} className="self-start">
          <ol className="space-y-3 px-5 py-4">
            {[t("howNext1", { date: formatDate(dueAt) }), t("howNext2"), t("howNext3")].map((line, i) => (
              <li key={i} className="flex gap-3 text-sm">
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-[var(--fx-accent-soft)] text-xs font-semibold text-[var(--fx-accent-ink)]">
                  {i + 1}
                </span>
                <span className="pt-0.5 text-muted-foreground">{line}</span>
              </li>
            ))}
          </ol>
          <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
            {t("uploadFooter")}{" "}
            <Link href="/portal/referrals" className="font-medium text-[var(--fx-accent-ink)] hover:underline">
              {t("navReferrals")}
            </Link>
            .
          </p>
        </Section>
      </div>
    </div>
  );
}
