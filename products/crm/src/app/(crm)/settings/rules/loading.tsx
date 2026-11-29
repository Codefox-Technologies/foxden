import { Loading, Skeleton } from "@brand/react/Skeleton";
import { ListFilterBarSkeleton, SettingsSectionSkeleton, StatCardSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig, features } from "@/config/env";
import { SettingsHeadSkeleton } from "../head-skeleton";

// Automation opens on an enabled/paused pair of tiles, which the shared settings
// skeleton leaves no room for, and its one section is a filter bar over a list
// of rules rather than the stack of prose lines that skeleton promises.
export default function SettingsRulesLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={112} partners={features.module("partners")} directory={Boolean(centralDirectoryConfig())} />

        <div className="mb-5 grid grid-cols-2 gap-3">
          {[0, 1].map((i) => (
            <StatCardSkeleton key={i} label={72} value={40} />
          ))}
        </div>

        <SettingsSectionSkeleton action={32}>
          <div className="px-5 pt-4 pb-5">
            <ListFilterBarSkeleton search={false} />
            <div className="fx-skel-stack" style={{ gap: 10 }}>
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={i} height={52} />
              ))}
            </div>
          </div>
        </SettingsSectionSkeleton>
      </div>
    </Loading>
  );
}
