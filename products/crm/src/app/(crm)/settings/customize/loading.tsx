import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { centralDirectoryConfig } from "@/config/env";
import { SettingsHeadSkeleton } from "../head-skeleton";

export default function CustomizeLoading() {
  return (
    <Loading>
      <div>
        <SettingsHeadSkeleton titleWidth={72} directory={Boolean(centralDirectoryConfig())} />
        <div className="space-y-6">
          <Skeleton width={134} height={40} />
          <SettingsSectionSkeleton lines={8} />
        </div>
      </div>
    </Loading>
  );
}
