import { Loading, Skeleton } from "@brand/react/Skeleton";
import { ListFilterBarSkeleton, SettingsSectionSkeleton, StatCardSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig } from "@/config/env";
import { SettingsHeadSkeleton } from "../head-skeleton";

export default function SettingsRulesLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={112} directory={Boolean(centralDirectoryConfig())} />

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
