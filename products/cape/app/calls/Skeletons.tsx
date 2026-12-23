import { DetailLayout } from "@/packages/brand/react/Layouts";
import { Loading, Skeleton, SkeletonCard, SkeletonRows, SkeletonText } from "@/packages/brand/react/Skeleton";
import styles from "./Calls.module.css";

export function CallSkeleton() {
  return <Loading label="Loading the call">
    <DetailLayout asideTitle="Details" asideTitleHidden
      main={<div className={styles.stack}><Skeleton height={220} /><SkeletonText lines={4} /><SkeletonCard /></div>}
      aside={<><SkeletonCard /><SkeletonCard /></>} />
  </Loading>;
}

export function CallerSkeleton() {
  return <Loading label="Loading calls with this number">
    <SkeletonRows rows={5} />
  </Loading>;
}
