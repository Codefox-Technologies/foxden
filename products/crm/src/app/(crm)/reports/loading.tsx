import { getTranslations } from "next-intl/server";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { features } from "@/config/env";
import { PageHeadSkeleton } from "@/components/skeletons";
import { SkeletonWords } from "@/components/skeleton-words";
import { TabSkeleton } from "./tab-skeleton";

/**
 * The shell (the head with the period and the rep picker, the tab row, the
 * dates line), then the Overview tab's body. Next passes `loading.tsx` no
 * params, so it cannot know the tab; a link into Reports from elsewhere opens
 * on Overview, and a switch between tabs keeps this shell on screen and shows
 * the tab's own skeleton from the Suspense boundary in `page.tsx`. Without a
 * body here the page was 1900px shorter while it loaded (Corwin).
 */
export default async function ReportsLoading() {
  const t = await getTranslations("reports");
  return (
    <div className="mx-auto w-full max-w-[1360px]">
      <Loading>
        <div className="space-y-5">
          <PageHeadSkeleton composition="overview" title={84} description={240} actions={[[292, 40], [142, "calc(var(--fx-control-h) + 2px)"]]} />
          <Skeleton width={490} height={43} style={{ maxWidth: "100%" }} />
          {/* The dates line in its own classes, its words in outline (the period's dates
              stood in for by a month's): on a phone the note runs to a second line. */}
          <p className="-mt-3 flex items-center gap-1.5 text-xs">
            <Skeleton width={14} height={14} style={{ flex: "none" }} />
            <strong className="font-medium">
              <SkeletonWords>1 Oct to 20 Oct</SkeletonWords>
            </strong>
            <span>
              <SkeletonWords>{`· ${t("viz.counted")}`}</SkeletonWords>
            </span>
          </p>
        </div>
      </Loading>
      <div className="mt-5">
        <TabSkeleton tab="overview" signature={features.corsac() || features.corsacPaper()} />
      </div>
    </div>
  );
}
