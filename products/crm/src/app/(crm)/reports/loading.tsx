import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeadSkeleton } from "@/components/skeletons";

export default function ReportsLoading() {
  return (
    <div className="mx-auto w-full max-w-[1360px]">
      <Loading>
        <div className="space-y-6">
          <PageHeadSkeleton composition="overview" title={84} description={240} actions={[[120, 40]]} />
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Skeleton height={180} />
            <Skeleton height={180} />
          </div>
          <Skeleton height={160} />
        </div>
      </Loading>
    </div>
  );
}
