import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * `(crm)/not-found.tsx` answered for every dead id in the app with one
 * sentence, so a stale link to a converted lead and a mistyped URL read the
 * same and neither said which list to go back to. Leads are the record most
 * often reached from an old email or a Pulse ticket, and the usual cause is a
 * conversion rather than a deletion — worth saying, because the person is
 * still in the CRM under a different noun.
 *
 * Scoped to `[id]` rather than to `leads/`, so it never answers for the route
 * guard on `leads/prospect`, which throws the same `notFound()` for a feature
 * that is switched off.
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
