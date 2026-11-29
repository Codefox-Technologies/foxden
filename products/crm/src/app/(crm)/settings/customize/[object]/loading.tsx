import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig, features } from "@/config/env";
import { SettingsHeadSkeleton } from "../../head-skeleton";

// Customise opens on its Fields / Layout switch over the one card, which the
// shared settings skeleton leaves no room for: the card landed 64px lower
// than it was drawn (Corwin).
export default function CustomizeLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={72} partners={features.module("partners")} directory={Boolean(centralDirectoryConfig())} />
        <div className="space-y-6">
          <Skeleton width={134} height={40} />
          <SettingsSectionSkeleton lines={8} />
        </div>
      </div>
    </Loading>
  );
}
