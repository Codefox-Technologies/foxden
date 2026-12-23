import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/** A merge removes one company of a pair, so links to it break; this says to look for the survivor. */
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
