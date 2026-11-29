import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeadSkeleton } from "@/components/list-skeleton";
import { FluidChartSkeleton } from "@brand/react/FluidCharts";
import { cx } from "@/components/ui";

// The page's own shape, so nothing moves when it lands: the heading, the four
// campaign tiles on their accent rule, then the campaign cards in the wide
// column with the sources beside them, and the runs card under the campaigns.
export default function CampaignsLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-6">
        <PageHeadSkeleton composition="collection" title={257} desc={413} actions={[141]} />

        <div className="fx-card grid grid-cols-2 overflow-hidden border-t-2 border-t-[var(--fx-accent)] lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={cx(
                "min-w-0 border-b border-border p-4 sm:p-5 lg:border-b-0 lg:border-r lg:last:border-r-0",
                i % 2 === 0 && "border-r",
                i >= 2 && "border-b-0",
              )}
            >
              <div className="flex h-5 items-center">
                <Skeleton width={110} height={12} />
              </div>
              <div className="mt-2.5 flex h-[30px] items-center">
                <Skeleton width={56} height={22} />
              </div>
              {/* The hint line the last tile carries, which sets its row's height: the
                  second row on a phone, the only row from lg. */}
              <div className={cx("mt-1 flex h-5 items-center", i < 2 && "max-lg:hidden")}>
                <Skeleton width={120} height={12} />
              </div>
            </div>
          ))}
        </div>

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
          <div className="min-w-0 space-y-6">
            <section className="space-y-3">
              <div className="flex h-[27px] items-center">
                <Skeleton width={320} height={18} style={{ maxWidth: "100%" }} />
              </div>
              <CampaignCard />
            </section>
            <div className="fx-card overflow-hidden">
              <Head width={112} />
              <div className="grid grid-cols-2 border-b border-border lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="px-5 py-3.5">
                    <Skeleton width={96} height={12} />
                    <Skeleton width={56} height={22} style={{ marginTop: 10 }} />
                    <Skeleton width={88} height={12} style={{ marginTop: 6 }} />
                  </div>
                ))}
              </div>
              <div className="border-b border-border px-5 py-4">
                <FluidChartSkeleton form="stack" />
              </div>
              {/* A run's row: two lines of text beside a 260px StackBar. */}
              <ul className="divide-y divide-border/60">
                {[0, 1, 2, 3, 4].map((i) => (
                  <li key={i} className="grid gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_260px] sm:items-center sm:gap-6">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Skeleton width={140} height={16} />
                        <Skeleton width={64} height={20} pill />
                      </div>
                      <Skeleton width="72%" height={12} style={{ marginTop: 6 }} />
                    </div>
                    <FluidChartSkeleton form="stack" />
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="fx-card self-start overflow-hidden">
            <Head width={176} />
            <ul className="divide-y divide-border/60">
              {[0, 1, 2, 3, 4].map((i) => (
                <li key={i} className="px-5 py-3">
                  <div className="flex justify-between">
                    <Skeleton width={140} height={14} />
                    <Skeleton width={56} height={20} pill />
                  </div>
                  <Skeleton width="85%" height={12} style={{ marginTop: 6 }} />
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </Loading>
  );
}

/** A card's head on its rule. */
function Head({ width }: { width: number }) {
  return (
    <div className="flex h-[3.25rem] items-center border-b border-border px-5">
      <Skeleton width={width} height={18} />
    </div>
  );
}

/**
 * A campaign's card: the head with its badges, the description, what it
 * produced, its three settings and the footer line, each at the card's own
 * height (Corwin).
 */
function CampaignCard() {
  return (
    <div className="fx-card overflow-hidden">
      <div className="flex h-[59px] items-center gap-2 border-b border-border px-5">
        <Skeleton width={160} height={18} />
        <Skeleton width={56} height={20} pill />
        <Skeleton width={104} height={20} pill />
      </div>
      {/* The campaign's description, then what it produced. */}
      <div className="px-5 pt-4">
        <div className="flex h-6 items-center">
          <Skeleton width="70%" height={12} />
        </div>
      </div>
      <div className="flex min-h-[78px] flex-wrap items-end gap-x-6 gap-y-3 px-5 py-4">
        <div className="shrink-0">
          <Skeleton width={48} height={20} />
          <Skeleton width={64} height={12} style={{ marginTop: 6 }} />
        </div>
        <div className="min-w-[180px] flex-1">
          <FluidChartSkeleton form="stack" />
        </div>
      </div>
      <div className="grid border-t border-border sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="border-b border-border/60 px-5 py-3">
            <div className="flex h-5 items-center">
              <Skeleton width={72} height={12} />
            </div>
            <div className="mt-1 flex h-[23px] items-center">
              <Skeleton width={120} height={14} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex h-[45px] items-center gap-4 px-5">
        <Skeleton width={112} height={12} />
        <Skeleton width={72} height={12} />
        <Skeleton width={160} height={12} />
      </div>
    </div>
  );
}
