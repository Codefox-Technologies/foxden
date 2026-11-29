import { Loading, Skeleton, SkeletonRows, SkeletonText } from "@/packages/brand/react/Skeleton";

/** While a call read is in the network: the shape of what it brings (the brand's bars), and the wait said once. The
 *  calls list waits inside its own table (`TableSkeleton`), under the filters it can draw at once. */

/** Call detail: the recording card, the transcript's lines. */
export function CallSkeleton() {
  return <Loading label="Loading call">
    <Skeleton height={220} />
    <div style={{ marginTop: 16 }}><SkeletonText lines={4} /></div>
  </Loading>;
}

/** The caller page: the tape, every call. */
export function CallerSkeleton() {
  return <Loading label="Loading caller history">
    <Skeleton height={140} />
    <div style={{ marginTop: 16 }}><SkeletonRows rows={3} /></div>
  </Loading>;
}
