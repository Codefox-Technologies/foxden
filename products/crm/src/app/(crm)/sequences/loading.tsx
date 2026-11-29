import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeadSkeleton, TabsSkeleton } from "@/components/list-skeleton";

// The page's own shape, band for band: the heading and its line, the four
// figures under the accent rule, the Filter menu, the three state tabs, the
// results line, then a card per sequence (its head, the steps on the left, the
// enrolments on the right). Each band at the page's own height (Corwin),
// and the page draws every band whatever the count, so the two always agree.
export default function SequencesLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px]">
        <PageHeadSkeleton composition="collection" title={122} desc={380} />
        <div className="fx-card mb-5 grid grid-cols-2 overflow-hidden border-t-2 border-t-[var(--fx-accent)] lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="min-w-0 border-border p-4 sm:p-5 lg:border-r lg:last:border-r-0">
              <div className="flex h-5 items-center">
                <Skeleton width={110} height={12} />
              </div>
              <div className="mt-2.5 flex h-[30px] items-center">
                <Skeleton width={56} height={24} />
              </div>
              <div className="mt-1 flex h-5 items-center">
                <Skeleton width={140} height={12} />
              </div>
            </div>
          ))}
        </div>
        <div className="mb-4 flex">
          <Skeleton width={79} className="h-[46px] sm:h-[38px]" />
        </div>
        <TabsSkeleton widths={[112, 72, 76]} />
        <div className="flex h-11 items-center">
          <Skeleton width={180} height={20} />
        </div>
        <div className="space-y-4">
          {[0, 1].map((card) => (
            <div key={card} className="fx-card overflow-hidden">
              <div className="flex min-h-[78px] items-start justify-between gap-3 border-b border-border px-5 py-3.5">
                <div className="space-y-2 pt-1">
                  <Skeleton width={220} height={16} />
                  <Skeleton width={300} height={12} style={{ maxWidth: "100%" }} />
                </div>
                <div className="fx-skel-inline">
                  <Skeleton width={64} height={20} />
                  <Skeleton width={52} height={20} />
                </div>
              </div>
              <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
                <div className="fx-skel-stack border-b border-border px-5 py-4 lg:border-r lg:border-b-0" style={{ gap: 14 }}>
                  <Skeleton width={130} height={12} />
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="fx-skel-stack" style={{ gap: 6 }}>
                      <Skeleton width={160} height={14} />
                      <Skeleton height={12} />
                    </div>
                  ))}
                </div>
                <div className="fx-skel-stack px-5 py-4" style={{ gap: 12 }}>
                  <Skeleton width={110} height={12} />
                  <Skeleton height={12} />
                  <div className="fx-skel-inline">
                    {[96, 120, 104].map((w, i) => (
                      <Skeleton key={i} width={w} height={22} style={{ borderRadius: 999 }} />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </Loading>
  );
}
