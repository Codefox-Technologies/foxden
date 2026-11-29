"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { CalendarSkeleton, CardsSkeleton, PageHeadSkeleton, TableSkeleton, calendarWeeks } from "@/components/list-skeleton";
import { SkeletonWords } from "@/components/skeleton-words";
import { FOCUS_RULE_DEFAULTS } from "@/modules/deals/board-focus";
import { cn as cx } from "@/lib/utils";
import styles from "../opportunities.module.css";

// The page's own shape in the view the URL asks for, so nothing slides when it
// arrives (Corwin). The board (the default) is the page's height: from
// 1280px the summary is its right-hand column, the bar, the Group by row and
// the stage map over the columns. Table and Cards put the summary over the
// list, then the discovery row, the stage strip and the rows. Every band wears
// the page's own classes, so the rail's narrower summary comes for free.
export default function DealsLoading() {
  return (
    <Suspense fallback={<DealsSkeleton view="board" />}>
      <FromUrl />
    </Suspense>
  );
}

function FromUrl() {
  const search = useSearchParams();
  const asked = search.get("view");
  return <DealsSkeleton view={asked === "table" || asked === "cards" || asked === "calendar" ? asked : "board"} weeks={calendarWeeks(search)} />;
}

function DealsSkeleton({ view, weeks = 5 }: { view: "board" | "table" | "cards" | "calendar"; weeks?: number }) {
  const board = view === "board";
  return (
    <Loading>
      <div className={cx("mx-auto w-full max-w-[1360px] space-y-5", board && styles.boardPage)}>
        <PageHeadSkeleton composition="collection" title={160} desc={233} actions={[109, -95, 136, 154]}>
          <Summary />
        </PageHeadSkeleton>
        <section className={board ? styles.boardList : undefined}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Skeleton width="auto" className="h-11 min-w-0 flex-1 max-sm:basis-full sm:h-9 sm:min-w-[15rem]" />
            <Skeleton width={79} className="h-[46px] sm:h-[38px]" />
            <Skeleton width={261} height={40} className="ms-auto" style={{ borderRadius: 12 }} />
          </div>
          {board ? (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <Skeleton width={325} height={40} style={{ borderRadius: 12, maxWidth: "100%" }} />
              <Skeleton width={300} height={12} className="max-sm:hidden" />
            </div>
          ) : null}
          <div className={cx("flex min-w-0 flex-col", styles.boardHost)}>
            {board ? (
              <>
                <div className={styles.map}>
                  {Array.from({ length: 7 }, (_, i) => (
                    <Skeleton key={i} width={104} height={26} pill />
                  ))}
                </div>
                <div className={styles.boardFrame}>
                  <div className={styles.board} data-board>
                    {Array.from({ length: 6 }, (_, c) => (
                      <section key={c} className={styles.column}>
                        <header className="space-y-2 px-3 pt-2.5 pb-2.5">
                          <Skeleton width={120} height={22} pill />
                          <Skeleton width={96} height={12} />
                          <Skeleton width={72} height={12} />
                        </header>
                        <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
                          {[0, 1, 2].map((i) => (
                            <div key={i} className="fx-card space-y-2 p-3" style={{ height: 150 }}>
                              <Skeleton width="75%" height={14} />
                              <Skeleton width="50%" height={12} />
                            </div>
                          ))}
                        </div>
                      </section>
                    ))}
                  </div>
                </div>
              </>
            ) : view === "calendar" ? (
              <CalendarSkeleton weeks={weeks} />
            ) : (
              <>
                <Skeleton height={36} width={360} className="mb-4" style={{ maxWidth: "100%" }} />
                <div className={cx("fx-card mb-4", styles.strip)}>
                  {Array.from({ length: 8 }, (_, i) => (
                    <div key={i} className={styles.bucket}>
                      <Skeleton width="70%" height={12} style={{ marginTop: 3 }} />
                      <Skeleton width={36} height={22} style={{ marginTop: 11 }} />
                      <Skeleton width="60%" height={12} style={{ marginTop: 10 }} />
                    </div>
                  ))}
                </div>
                {view === "table" ? (
                  <div className="fit-screen">
                    <TableSkeleton columns={8} row={84} />
                  </div>
                ) : (
                  <CardsSkeleton height={283} />
                )}
              </>
            )}
          </div>
        </section>
      </div>
    </Loading>
  );
}

/**
 * `PipelineSummary`: the weighted hero beside the four tiles over the owners
 * band, in its own classes. The names and the lines under them are the
 * summary's words in outline, the figures in them a typical pipeline's, so a
 * tile whose name or line runs to two on a phone does here too (Corwin:
 * the strip came in 13px taller than its outline).
 */
function Summary() {
  const t = useTranslations("deals.list.summary");
  const month = new Intl.DateTimeFormat("en-GB", { month: "long" }).format(new Date());
  // The head band's scope line and figures band in outline (pipeline-summary.tsx), in the library's classes.
  const figures = [
    [t("weighted"), "3 800 USD", t("weightedHint")],
    [t("open"), "21 000 USD", t("openHint", { count: 8 })],
    [t("closing"), "6", `5 000 USD · ${t("closingIn", { month })}`],
    [t("moved", { days: FOCUS_RULE_DEFAULTS.movedDays }), "6", t("movedHint", { days: FOCUS_RULE_DEFAULTS.movedDays })],
    [t("attention"), "0", t("attentionNone")],
  ];
  return (
    <section className="grid min-w-0 gap-3">
      <p className="fx-scope-line"><SkeletonWords>{t("wholeTeam")}</SkeletonWords></p>
      <div className="fx-figures">
        {figures.map(([name, value, detail], i) => (
          <div key={i} className="fx-figure">
            <span className="fx-figure-name"><SkeletonWords>{name!}</SkeletonWords></span>
            <span className="fx-figure-value"><SkeletonWords>{value!}</SkeletonWords></span>
            <span className="fx-figure-detail"><SkeletonWords>{detail!}</SkeletonWords></span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-xs"><SkeletonWords>{t("owners")}</SkeletonWords></span>
        {[132, 139, 139].map((w, i) => (
          <Skeleton key={i} width={w} height={30} pill />
        ))}
      </div>
    </section>
  );
}
