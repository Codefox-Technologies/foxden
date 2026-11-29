import { Coins } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { Loading } from "@brand/react/Skeleton";
import { SettingsSectionSkeleton } from "@/components/skeletons";
import { SettingsPageHeader, SettingsStack } from "../components";

/** Currencies' own head, its line on two rows, over its two cards (Corwin). */
export default async function CurrenciesLoading() {
  const t = await getTranslations("settings.currencies");
  return (
    <Loading>
      <div>
        <SettingsPageHeader icon={Coins} title={t("title")} description={t("description")} />
        <SettingsStack>
          <SettingsSectionSkeleton lines={5} />
          <SettingsSectionSkeleton lines={5} />
        </SettingsStack>
      </div>
    </Loading>
  );
}
