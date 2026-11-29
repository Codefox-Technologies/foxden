import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";
import { Section } from "./_parts";
import { Bar, Line, ParagraphSkeleton, RowsSkeleton, StripSkeleton } from "./_skeletons";
import styles from "../portal.module.css";

/**
 * Home in outline: the greeting and the next step, the strip, the journey and
 * the rows, in the page's own cards (Corwin). Drawn for a partner with
 * referrals, which is most of them; the one line of the greeting that is the
 * same for everybody is in words.
 */
export default async function PortalLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="space-y-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
          <section className={cx("fx-card flex flex-col justify-end p-6 sm:p-7", styles.hello)}>
            <Line className="text-xs font-medium" width={160} height={10} />
            <Line className="mt-2 text-3xl font-semibold" width={208} height={28} />
            <p className="mt-2 text-sm text-muted-foreground">{t("overviewIntro")}</p>
          </section>
          <section className="fx-card flex flex-col p-6">
            <Line className="text-xs font-medium" width={96} height={10} />
            <div className="mt-2 text-lg leading-snug font-semibold">
              <Line width="80%" height={16} />
              <Line width="55%" height={16} />
            </div>
            <div className="mt-1.5 text-sm">
              <Line width="100%" />
              <Line width="70%" />
            </div>
            <Skeleton width={144} height={36} className="mt-4" />
          </section>
        </div>
        <StripSkeleton hints={{ 2: t("tiles.paidToYouDetail"), 3: t("tiles.windowsClosingSoon") }} />
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-6">
            <Section title={<Bar width={120} />} aside={<Bar width={160} />}>
              <ol className={cx(styles.journey, "px-5 py-5")}>
                {[0, 1, 2, 3].map((i) => (
                  <li key={i} className={styles.step}>
                    <span className={styles.marker} />
                    <Line className={styles.stepLabel} width={72} />
                    <Line className={styles.stepCount} width={24} height={20} />
                  </li>
                ))}
              </ol>
            </Section>
            <Section title={<Bar width={136} />} aside={<Bar width={72} />}>
              <RowsSkeleton rows={5} />
            </Section>
          </div>
          <div className="min-w-0">
            <Section title={t("howTitle")}>
              <ParagraphSkeleton />
            </Section>
          </div>
        </div>
      </div>
    </Loading>
  );
}
