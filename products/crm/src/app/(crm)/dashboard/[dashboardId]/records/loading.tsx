import { Loading, Skeleton } from "@brand/react/Skeleton";
import { PageHeadSkeleton, TableSkeleton } from "@/components/list-skeleton";

/**
 * The records behind a number: its name, the dashboard and dates beside it and
 * the way back, the count, then the table. It had no skeleton of its own, so a
 * click on a number left the dashboard on screen until the list arrived
 * (Corwin).
 */
export default function DashboardRecordsLoading() {
  return (
    <Loading>
      <div className="fit-view mx-auto w-full max-w-[1360px]">
        <PageHeadSkeleton composition="collection" title={172} desc={188} actions={[174]} />
        <div className="pb-3">
          <div className="flex h-5 items-center">
            <Skeleton width={219} height={12} />
          </div>
        </div>
        <TableSkeleton columns={5} row={58} head={36} />
      </div>
    </Loading>
  );
}
