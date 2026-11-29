import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeading } from "../_heading";
import { Section } from "../_parts";
import { Bar, Line, ParagraphSkeleton, StripSkeleton } from "../_skeletons";

/**
 * Earnings in outline: the page's heading, the strip, the shares, the payments
 * and how a share is paid, in the page's own cards and order (Corwin).
 * It had a list of rows where the shares card is and the cards in another order.
 */
export default async function PortalEarningsLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="space-y-6">
        <PageHeading title={t("earningsTitle")} subtitle={t("earningsSubtitle")} />
        <StripSkeleton cols={3} hints={{ 0: t("tiles.paidToYouDetail") }} />
        <Section title={t("sharesTitle")} aside={<Bar width={48} />}>
          <ul className="divide-y divide-border">
            <li className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-5 py-3.5 md:grid-cols-[auto_minmax(0,1.3fr)_repeat(4,minmax(0,1fr))]">
              <Skeleton pill width={32} height={32} />
              <span className="min-w-0">
                <Line className="text-sm font-semibold" width={160} />
                <Line className="text-xs" width={88} height={10} />
              </span>
              <span className="col-span-2 grid grid-cols-2 gap-x-4 gap-y-2 md:col-span-4 md:grid-cols-4">
                {[0, 1, 2, 3].map((j) => (
                  <span key={j} className="min-w-0">
                    <Line className="text-xs" width={72} height={10} />
                    <Line className="text-sm font-medium" width={64} />
                  </span>
                ))}
              </span>
            </li>
          </ul>
        </Section>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
          <Section title={t("payments")} className="min-w-0 self-start">
            {/* Not "no payments yet": while it loads, that is not known. */}
            <ParagraphSkeleton lines={1} className="px-5 py-4 text-sm" />
          </Section>
          <Section title={t("howTitle")} className="self-start">
            <ParagraphSkeleton />
            <p className="border-t border-border px-5 py-3 text-xs leading-relaxed text-muted-foreground">{t("earningsNote")}</p>
          </Section>
        </div>
      </div>
    </Loading>
  );
}
