import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * A dead lead link is usually a conversion, not a deletion, so this says the person may be under a
 * different noun. Scoped to `[id]`, so it never answers for the route guard on `leads/prospect`, which
 * throws the same `notFound()`.
 */
export default async function LeadNotFound() {
  const t = await getTranslations("leads.notFound");
  return (
    <RecordNotFound
      title={t("title")}
      hint="It was deleted, or it has been converted and now lives as a contact and an opportunity. Search by name or mobile finds the person either way."
      links={[
        { href: "/leads", label: t("all") },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
