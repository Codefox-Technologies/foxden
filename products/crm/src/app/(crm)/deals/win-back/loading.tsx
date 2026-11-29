import { getTranslations } from "next-intl/server";
import { Skeleton } from "@brand/react/Skeleton";
import { ListSkeleton } from "@/components/list-skeleton";
import { SkeletonWords } from "@/components/skeleton-words";

// The page's own shape in the view the URL asks for (Corwin): the
// heading and its line, the reasons beside the twelve months, the bar with the
// filter and the view switch, four tabs, the results line, then the table or
// the cards. The page draws the reasons card whatever the count, so the two
// always agree.
export default async function WinBackLoading() {
  const t = await getTranslations("deals.winback.hub");
  return (
    <ListSkeleton
      head={[159, 328]}
      actions={[]}
      summary={<Reasons />}
      views={["table", "cards"]}
      viewSwitch={123}
      tabs={[85, 99, 96, 138]}
      // The results line's words, the count and value a typical hub's: on a phone it runs to two rows.
      results={[
        <>
          <strong className="font-medium">
            <SkeletonWords>{t("count", { count: 12 })}</SkeletonWords>
          </strong>
          <SkeletonWords>{` · ${t("valueLost", { value: "48 000 USD" })}`}</SkeletonWords>
        </>,
        <SkeletonWords>{t("order")}</SkeletonWords>,
      ]}
      table={{ columns: 6, row: 58 }}
      card={224}
    />
  );
}

/** The reasons chips beside the months' bars, on the accent rule. */
function Reasons() {
  return (
    <div className="fx-card mb-5 grid overflow-hidden border-t-2 border-t-[var(--fx-accent)] lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <div className="border-b border-border px-4 py-3 lg:border-r lg:border-b-0">
        <div className="flex h-5 items-center">
          <Skeleton width={140} height={12} />
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[168, 140, 188, 120].map((w, i) => (
            <Skeleton key={i} width={w} height={26} pill />
          ))}
        </div>
      </div>
      <div className="px-4 py-3">
        <div className="flex h-5 items-center">
          <Skeleton width={200} height={12} />
        </div>
        <div className="mt-1.5 grid h-[69px] grid-cols-12 items-end gap-1">
          {Array.from({ length: 12 }, (_, i) => (
            <Skeleton key={i} height={44} />
          ))}
        </div>
      </div>
    </div>
  );
}
