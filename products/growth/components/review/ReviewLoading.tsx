"use client";

import { useRouter } from "next/navigation";
import { ReviewPanel } from "@/packages/brand/react/ReviewQueue";
import { Loading, Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";

/** `onClose` while the drawer is drawn on the press, before the address has moved. */
export function ReviewLoading({ heading, onClose }: { heading: string; onClose?: () => void }) {
  const router = useRouter();
  return (
    <ReviewPanel heading={heading} onClose={onClose ?? (() => router.back())} itemKey="loading">
      <Loading label="Opening the review">
        <div className="growth-review">
          <div className="growth-review-brief">
            <Skeleton width="60%" height={14} />
            <Skeleton width="85%" height={28} />
            <SkeletonText lines={2} />
          </div>
          <div className="growth-review-thing">
            <Skeleton width="100%" height={320} />
          </div>
        </div>
      </Loading>
    </ReviewPanel>
  );
}
