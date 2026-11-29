import { Building2 } from "lucide-react";
import { Loading } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../components";
import { SETTINGS_HEADS } from "../heads";

/** Company matching's own head, its line on two rows, over its three cards (Corwin). */
export default function CompanyMatchingLoading() {
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={Building2} {...SETTINGS_HEADS.companyMatching} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={5} />
          <SettingsSectionSkeleton lines={5} />
          <SettingsSectionSkeleton lines={6} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
