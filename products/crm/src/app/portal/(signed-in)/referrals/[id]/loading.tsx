import { getTranslations } from "next-intl/server";
import { ArrowLeft } from "lucide-react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { Section } from "../../_parts";
import { BandSkeleton, FaceSkeleton, Line, ParagraphSkeleton, StripSkeleton } from "../../_skeletons";
import styles from "../../../portal.module.css";

/**
 * One referral in outline: the way back, the header with its face and its
 * journey, the strip, two columns, in the page's own cards (Corwin).
 * The header had no face and no journey markers and came in 300px short on a
 * phone, so everything under it jumped when it landed.
 */
export default async function PortalReferralLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="space-y-6">
        <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
          <ArrowLeft className="size-4" aria-hidden />
          {t("backToReferrals")}
        </span>
        <section className="fx-card overflow-hidden">
          <BandSkeleton />
          <div className="px-5 pb-5 sm:px-6">
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-end sm:gap-4">
              <FaceSkeleton />
              <div className="min-w-0 pb-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {/* A name the width of most, with its badge on the same line (the page keeps it there on a phone). */}
                  <Line className="text-2xl font-semibold" width={180} height={22} />
                  <Skeleton pill width={88} height={22} />
                </div>
                <Line className="mt-0.5 text-sm" width={220} />
              </div>
            </div>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm">
              {/* Your contact, and a date beside it: one row, as on most referrals. */}
              <Line width={136} />
              <Line width={120} />
            </div>
          </div>
          <div className="border-t border-border bg-[var(--fx-surface)] px-5 py-5 sm:px-6">
            <h2 className="mb-4 text-sm font-semibold">{t("whereItIs")}</h2>
            <ol className={styles.journey}>
              {[0, 1, 2, 3].map((i) => (
                <li key={i} className={styles.step}>
                  <span className={styles.marker} />
                  <Line className={styles.stepLabel} width={72} />
                  {/* A step reached shows its date. On a phone most referrals also run a
                      step's words to a second line (its stage, a long label); on a
                      desktop they fit beside the marker. */}
                  {i < 3 ? <Line className={styles.stepMeta} width={64} height={10} /> : null}
                  {i === 2 ? <Line className={`${styles.stepMeta} sm:hidden`} width={88} height={10} /> : null}
                </li>
              ))}
            </ol>
          </div>
        </section>
        {/* Most referrals are not yet valued, so the value's hint shows; the window's
            hint is two lines until revenue starts, which is where most of them are. */}
        <StripSkeleton hints={{ 0: t("valueLater"), 3: 2 }} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-6">
            <Section title={t("payments")}>
              <ParagraphSkeleton lines={1} className="px-5 py-4 text-sm" />
            </Section>
            <Section title={t("howTitle")}>
              <ParagraphSkeleton />
            </Section>
          </div>
          <div className="min-w-0">
            <Section title={t("everyStep")}>
              <ol className="px-5 py-3">
                {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
                  <li key={i} className="flex items-center justify-between gap-4 py-1.5 text-sm">
                    <Line width={[120, 96, 136, 104, 128, 88, 112, 96, 72][i]!} />
                    <Line className="text-xs" width={72} height={10} />
                  </li>
                ))}
              </ol>
            </Section>
          </div>
        </div>
      </div>
    </Loading>
  );
}
