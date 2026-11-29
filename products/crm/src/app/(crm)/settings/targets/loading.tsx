import { Target } from "lucide-react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../components";
import { SETTINGS_HEADS } from "../heads";

/** Sales targets' own head, its line on three rows and its two buttons, over its two cards (Corwin). */
export default function TargetsLoading() {
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={Target} {...SETTINGS_HEADS.targets} actions={<><Skeleton width={163} height={36} /><Skeleton width={172} height={36} /></>} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={6} />
          <SettingsSectionSkeleton lines={7} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
