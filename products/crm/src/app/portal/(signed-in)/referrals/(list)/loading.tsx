import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeading } from "../../_heading";
import { Bar, RowsSkeleton } from "../../_skeletons";

/**
 * The referrals list, in outline: the page's own heading, the buckets, the
 * filter bar and the rows, at the sizes the page draws them (Corwin).
 * The bars were shorter than the real controls, and on a phone the rows came
 * in 70px below where their outline had been.
 */
export default async function PortalReferralsLoading() {
  const t = await getTranslations("portal");
  return (
    <Loading>
      <div className="space-y-5">
        <PageHeading title={t("referralsTitle")} subtitle={t("referralsSubtitle")} />
        {/* The buckets: `Segmented`'s underline row, a bar in each tab. */}
        <div className="-mx-4 overflow-hidden px-4 sm:mx-0 sm:px-0">
          <div className="-mx-1 flex gap-1 overflow-hidden border-b border-border/60 px-1">
            {[40, 80, 84, 40, 104].map((width, i) => (
              <span key={i} className="-mb-px shrink-0 border-b-2 border-transparent px-2 py-2.5 text-xs font-semibold sm:px-3 sm:text-sm">
                <Bar width={width} />
              </span>
            ))}
          </div>
        </div>
        {/* `ListFilterBar`: search (a row of its own on a phone), Filter, and the sort at the far end. */}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Skeleton width="auto" height="var(--fx-control-h)" className="min-w-0 flex-1 max-sm:basis-full" />
          <Skeleton width={80} height="calc(var(--fx-control-h) + 2px)" />
          <Skeleton width={200} height={40} className="ms-auto" />
        </div>
        <section className="fx-card overflow-hidden">
          <RowsSkeleton rows={8} />
        </section>
      </div>
    </Loading>
  );
}
