import { Loading, Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";
import { PageHeadSkeleton } from "@/components/skeletons";

/**
 * A dashboard's frame while it loads, here and for every built dashboard under
 * it: the head with the switcher and its button, the period with the Filter
 * menu and the dates line under them, then the twelve-column grid of widget
 * cards (Corwin). Which widgets a dashboard holds and how wide each is
 * are its owner's, so the grid shows a wide card beside a narrow one and a row
 * of thirds, each card in a widget's chrome: the ruled head with its name and
 * the clock chips, then its body.
 */
export default function DashboardLoading() {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-5">
        <PageHeadSkeleton composition="overview" title={120} description={420} actions={[117, 61]} />
        <div className="space-y-3">
          <div className="flex flex-wrap items-start gap-2">
            <Skeleton width={662} height={40} style={{ maxWidth: "100%" }} />
            {/* The Filter menu's pill: the control height and its border, touch-sized on a phone. */}
            <Skeleton width={79} height="calc(var(--fx-control-h) + 2px)" />
          </div>
          <div className="flex h-5 items-center gap-1.5">
            <Skeleton width={14} height={14} />
            <Skeleton width={140} height={12} />
          </div>
        </div>
        <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2 lg:grid-cols-12">
          <Widget span="md:col-span-2 lg:col-span-8" rows={9} />
          <Widget span="lg:col-span-4" rows={9} />
          {[0, 1, 2].map((i) => (
            <Widget key={i} span="lg:col-span-4" rows={4} />
          ))}
        </div>
      </div>
    </Loading>
  );
}

/** A widget: the ruled head (its name, then the clock and source chips), then labelled bars. */
function Widget({ span, rows }: { span: string; rows: number }) {
  return (
    <div className={cx("fx-card min-w-0 overflow-hidden", span)}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
        <div className="flex h-[27px] items-center">
          <Skeleton width={136} height={18} />
        </div>
        <Skeleton width={163} height={22} pill style={{ maxWidth: "40%" }} />
      </div>
      <div className="px-5 py-4">
        <Skeleton width="60%" height={12} />
        <div className="mt-6 space-y-6">
          {Array.from({ length: rows }, (_, i) => (
            <div key={i} className="space-y-2">
              <div className="flex justify-between">
                <Skeleton width="35%" height={14} />
                <Skeleton width={24} height={14} />
              </div>
              <Skeleton height={12} width={`${96 - i * 9}%`} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
