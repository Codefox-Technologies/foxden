import { getTranslations } from "next-intl/server";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";

const TABS = { partners: "/partners", leads: "/partner-leads" } as const;

export async function PartnerTabs({ tab }: { tab: keyof typeof TABS }) {
  const t = await getTranslations("partners.lists");
  return (
    <SegmentedLinks
      label={t("label")}
      value={tab}
      options={(Object.keys(TABS) as Array<keyof typeof TABS>).map((value) => ({ value, label: t(value) }))}
      href={(value) => TABS[value]}
      className="mb-4 w-fit"
    />
  );
}
