import { Suspense } from "react";
import { WorkspaceSkeleton } from "@/components/WorkspaceSkeleton";
import { OverviewWorkspace } from "@/components/overview/OverviewWorkspace";
export const metadata = { title: "Overview" };
export default function Overview() {
  return (
    // Tiles, because that is what arrives: the placeholder is the shape of the
    // board, not a list of rows that never appears here.
    <Suspense fallback={<WorkspaceSkeleton shape="tiles" />}>
      <OverviewWorkspace />
    </Suspense>
  );
}
