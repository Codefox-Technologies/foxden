import { KeyRound } from "lucide-react";
import { Loading } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../components";
import { SETTINGS_HEADS } from "../heads";

/** API keys' own head, its line on its own row, over its first cards (Corwin). */
export default function McpLoading() {
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={KeyRound} {...SETTINGS_HEADS.mcp} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={2} action={88} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
