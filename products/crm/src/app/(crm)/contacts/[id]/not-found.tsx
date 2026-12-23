import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * Contacts are merged into each other, so the row may be gone while the person is not; this says so, or a
 * rep makes the duplicate again.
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
