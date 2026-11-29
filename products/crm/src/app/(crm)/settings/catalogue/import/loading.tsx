import { Upload } from "lucide-react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../../components";
import { SETTINGS_HEADS } from "../../heads";

/** The import's own head, its line on two rows and its way back, over the wizard (Corwin). */
export default function ImportProductsLoading() {
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={Upload} {...SETTINGS_HEADS.catalogueImport} actions={<Skeleton width={162} height={30} />} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={8} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
