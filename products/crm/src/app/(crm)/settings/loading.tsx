import { Loading } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig } from "@/config/env";
import { SettingsHeadSkeleton } from "./head-skeleton";

/** Covers every nested settings route with no loading.tsx of its own. */
export default function SettingsLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={120} directory={Boolean(centralDirectoryConfig())} />
        <div className="space-y-6">
          <SettingsSectionSkeleton lines={4} />
          <SettingsSectionSkeleton lines={3} />
          <SettingsSectionSkeleton lines={2} />
        </div>
      </div>
    </Loading>
  );
}
