import { Package } from "lucide-react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../../components";
import { SETTINGS_HEADS } from "../../heads";

/** The catalogue's own head, its line on two rows and its import button, over its three cards (Corwin). */
export default function CatalogueLoading() {
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={Package} {...SETTINGS_HEADS.catalogue} actions={<Skeleton width={192} height={30} />} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={4} action={104} />
          <SettingsSectionSkeleton lines={6} action={112} />
          <SettingsSectionSkeleton lines={5} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
