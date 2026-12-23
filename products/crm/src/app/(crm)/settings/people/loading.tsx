import { Loading, Skeleton } from "@brand/react/Skeleton";
import { ListFilterBarSkeleton, SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig } from "@/config/env";
import { SettingsHeadSkeleton } from "../head-skeleton";

export default function SettingsPeopleLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={72} directory={Boolean(centralDirectoryConfig())} />

        <div className="fx-card mb-6 grid grid-cols-2 overflow-hidden border-t-2 border-t-[var(--fx-accent)] sm:grid-flow-col sm:auto-cols-fr sm:grid-cols-none">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={`border-border px-5 py-4 ${i > 0 ? "sm:border-l" : ""} ${i % 2 === 1 ? "max-sm:border-l" : ""} ${i >= 2 ? "max-sm:border-t" : ""}`}>
              <div className="flex h-5 items-center">
                <Skeleton width={88} height={12} />
              </div>
              <div className="mt-1.5 flex h-[30px] items-center">
                <Skeleton width={40} height={22} />
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-6">
          <SettingsSectionSkeleton>
            <div className="p-5">
              <ListFilterBarSkeleton />
              <div className="fx-skel-stack">
                {Array.from({ length: 8 }, (_, i) => (
                  <Skeleton key={i} height={16} width={["100%", "84%", "92%"][i % 3]} />
                ))}
              </div>
            </div>
          </SettingsSectionSkeleton>
          <SettingsSectionSkeleton lines={2} />
        </div>
      </div>
    </Loading>
  );
}
