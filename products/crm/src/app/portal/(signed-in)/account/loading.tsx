import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { Field } from "@/components/ui";
import { Section } from "../_parts";
import { BandSkeleton, FaceSkeleton, Line } from "../_skeletons";

/**
 * Account in outline: who they are, the agreement, the partnership, in the
 * page's own cards (Corwin). The header card had no face on its band and
 * came in 110px short on a phone.
 */
export default async function PortalAccountLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="mx-auto max-w-3xl space-y-6">
        <section className="fx-card overflow-hidden">
          <BandSkeleton />
          <div className="flex flex-col items-start gap-3 px-5 pb-5 sm:flex-row sm:items-end sm:gap-4 sm:px-6">
            <FaceSkeleton />
            <div className="min-w-0 pb-0.5">
              <Line className="text-2xl font-semibold" width={200} height={22} />
              <Line className="mt-0.5 text-sm" width={220} />
            </div>
          </div>
          <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground sm:px-6">{t("detailsChangeNote")}</p>
        </section>
        <Section title={t("agreementTitle")}>
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
            <div className="flex min-w-0 items-start gap-3">
              <Skeleton width={20} height={20} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <Line className="text-sm font-medium" width={160} />
                <Line className="mt-0.5 text-xs" width={220} height={10} />
              </div>
            </div>
            <Skeleton width={241} height={36} />
          </div>
        </Section>
        <Section title={t("partnershipTitle")}>
          <dl className="divide-y divide-border/60 px-5 py-1.5">
            {[0, 1].map((i) => (
              <div key={i} className="flex items-baseline justify-between gap-4 py-2.5">
                <Line className="text-xs" width={88} height={10} />
                <Line className="text-sm font-medium" width={120} />
              </div>
            ))}
            {/* What the partnership covers: every partnership has its line, most of them short. */}
            <div className="py-2.5">
              <dt className="text-xs text-muted-foreground">{t("partnershipNature")}</dt>
              <Line className="mt-1 text-sm" width="70%" />
            </div>
          </dl>
          <p className="border-t border-border px-5 py-3 text-xs leading-relaxed text-muted-foreground">{t("termsReadOnly")}</p>
        </Section>
        <Section title={t("changePassword")}>
          {/* The form's own fields with their words (the same for everybody), the
              rule under the new password, and its button, touch-sized on a phone. */}
          <div className="max-w-md px-5 py-4">
            <div className="space-y-4">
              <Field label={t("currentPassword")}><Skeleton height="var(--fx-control-h)" /></Field>
              <Field label={t("newPassword")} hint={t("passwordRule")}><Skeleton height="var(--fx-control-h)" /></Field>
              <Field label={t("confirmPassword")}><Skeleton height="var(--fx-control-h)" /></Field>
              <Skeleton width={136} className="h-11 sm:h-9" />
            </div>
          </div>
        </Section>
      </div>
    </Loading>
  );
}
