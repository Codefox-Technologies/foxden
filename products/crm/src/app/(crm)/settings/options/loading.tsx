import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig, features } from "@/config/env";
import { SettingsHeadSkeleton } from "../head-skeleton";

/**
 * Options is not a plain stack: its cards run in groups under a micro-label,
 * with the index of them beside the cards on a wide screen and over them in
 * one bar below that. The shared settings skeleton drew its cards the full
 * width, 228px wider than these (Corwin).
 */
export default function OptionsLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={72} partners={features.module("partners")} directory={Boolean(centralDirectoryConfig())} />
        <div className="mb-6 flex gap-1 overflow-hidden rounded-xl border border-border bg-card p-1.5 xl:hidden">
          {[88, 120, 96, 104, 80, 112].map((width, i) => (
            <Skeleton key={i} width={width} height={24} style={{ flex: "none" }} />
          ))}
        </div>
        <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_196px]">
          <div className="min-w-0 space-y-10">
            {[[2, 4], [3]].map((group, g) => (
              <div key={g} className="space-y-4">
                <div className="flex h-[17px] items-center gap-3">
                  <Skeleton width={56} height={10} />
                  <span className="h-px flex-1 bg-border" />
                </div>
                <div className="space-y-6">
                  {group.map((lines, i) => (
                    <SettingsSectionSkeleton key={i} lines={lines} />
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="hidden xl:block">
            <div className="mb-2 flex h-[17px] items-center px-2">
              <Skeleton width={80} height={10} />
            </div>
            {[3, 4, 2].map((count, g) => (
              <div key={g} className="mb-3">
                {Array.from({ length: count + 1 }, (_, i) => (
                  <div key={i} className={`flex h-6 items-center px-2 ${i ? "pl-4" : ""}`}>
                    <Skeleton width={i ? 112 : 72} height={10} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </Loading>
  );
}
