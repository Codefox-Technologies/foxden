import { Loading } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig, features } from "@/config/env";
import { SettingsHeadSkeleton } from "./head-skeleton";

/**
 * Covers /settings and every nested settings route with no loading.tsx of its
 * own: they are all a heading over a stack of cards, each a ruled head (the
 * name and one line) over its controls.
 */
export default function SettingsLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={120} partners={features.module("partners")} directory={Boolean(centralDirectoryConfig())} />
        <div className="space-y-6">
          <SettingsSectionSkeleton lines={4} />
          <SettingsSectionSkeleton lines={3} />
          <SettingsSectionSkeleton lines={2} />
        </div>
      </div>
    </Loading>
  );
}
