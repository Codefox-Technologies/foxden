import {
  Loading,
  SkeletonCard,
  SkeletonFilterBar,
  SkeletonHeader,
  SkeletonRows,
  SkeletonTable,
  SkeletonTiles,
} from "@/packages/brand/react/Skeleton";

/* One placeholder for the whole wait.

   A staff screen used to show three things in a row: the route's Suspense
   fallback (the words "Loading workspace…", centred, repeated literally in all
   eight page files), then WorkspaceGate's spinner while /workspace was
   fetched, then the content. Two different loading states for one wait, and
   the first was the least finished thing in the product — five components one
   level in already drew a real skeleton.

   Both moments now render this, so one placeholder stays on screen from first
   paint until the workspace lands.

   `shape` says which screen is waiting, because a placeholder that is not the
   shape of what arrives is a layout shift with extra steps: a settings form
   and a statistics board do not look like a list of conversations. The shapes
   themselves are the suite's own (Skeleton.tsx), and the `.fx-skel` rules
   behind them were already in Culpeo's bundle, unused, while the product
   hand-rolled `.loading-rows` in inbox.css. The rail is drawn empty on
   purpose: the real one needs the account and the page list, which is exactly
   what has not arrived yet, and `.fx-rail` gives it the right width and rule
   from shell.css so the content does not jump sideways when the real rail
   replaces it. `tests/route-loading.test.ts` fails on any class here that no
   stylesheet this product loads defines. */
export type WorkspaceShape = "list" | "table" | "tiles" | "form";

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
