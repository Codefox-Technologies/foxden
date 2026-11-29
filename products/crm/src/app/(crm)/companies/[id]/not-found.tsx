import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * Company ids die in the duplicate merge, which is a routine operation here:
 * `merge_companies` keeps one record and removes the other, so every link to
 * the loser breaks at once, including the ones in exports people are reading
 * that week. The app-wide 404 did not mention the merge, so the reader had no
 * reason to go looking for the survivor. Worded like the lead's.
 */
export default async function CompanyNotFound() {
  const t = await getTranslations("companies.notFound");
  return (
    <RecordNotFound
      title={t("title")}
      hint="It was deleted, or merged into another company: a merge keeps one record and its people, and removes the other. Search by name or domain to find the one that survived."
      links={[
        { href: "/companies", label: t("all") },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
