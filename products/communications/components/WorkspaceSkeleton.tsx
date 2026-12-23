import {
  Loading,
  SkeletonCard,
  SkeletonFilterBar,
  SkeletonHeader,
  SkeletonRows,
  SkeletonTable,
  SkeletonTiles,
} from "@/packages/brand/react/Skeleton";

type WorkspaceShape = "list" | "table" | "tiles" | "form";

export function WorkspaceSkeleton({ shape = "list", rows = 6 }: { shape?: WorkspaceShape; rows?: number }) {
  return (
    <div className="fx-shell">
      <div className="fx-rail" aria-hidden />
      <main className="fx-shell-main">
        <Loading label="Loading workspace">
          <div className="workspace-skeleton">
            <SkeletonHeader actions={shape === "form" ? 0 : 1} />
            {shape === "list" && <SkeletonRows rows={rows} />}
            {shape === "table" && (
              <>
                <SkeletonFilterBar fields={3} />
                <SkeletonTable columns={5} rows={rows} />
              </>
            )}
            {shape === "tiles" && (
              <>
                <SkeletonTiles count={4} />
                <SkeletonCard lines={6} />
              </>
            )}
            {shape === "form" && (
              <>
                <SkeletonCard lines={4} />
                <SkeletonCard lines={3} />
              </>
            )}
          </div>
        </Loading>
      </main>
    </div>
  );
}
