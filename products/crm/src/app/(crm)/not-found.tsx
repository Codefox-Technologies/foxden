import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * Unlike the portal's, this may be helpful: a person here may read every record, so there is nothing to
 * leak.
 */
export default async function CrmNotFound() {
  const t = await getTranslations("nav");
  return (
    <RecordNotFound
      title="Not found"
      hint="There is nothing at this address. The link is wrong, or what it pointed to was deleted."
      links={[
        { href: "/", label: "Back to the Overview" },
        { href: "/leads", label: t("leads") },
        { href: "/deals", label: "Opportunities" },
      ]}
    />
  );
}
