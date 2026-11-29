import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * A dead contact link nearly always has a live successor: contacts are what
 * the duplicate-company merge and `createOrMergeContact` fold into each other,
 * so the row is gone but the person is not. The app-wide 404 said only that the
 * record was gone, which sends a rep off to create the duplicate again.
 */
export default async function ContactNotFound() {
  const t = await getTranslations("contacts.notFound");
  return (
    <RecordNotFound
      title={t("title")}
      hint="It was deleted, or merged into another record. Search by name or mobile before adding them again. A merge keeps the person and drops only the duplicate."
      links={[
        { href: "/contacts", label: t("all") },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
