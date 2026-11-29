import { getTranslations } from "next-intl/server";
import { RecordNotFound } from "@/components/route-states";

/**
 * A 404 inside the CRM.
 *
 * Twelve `notFound()` calls — nine for a record that does not exist or was
 * deleted in another tab (a deal, contact, lead, company, partner, campaign),
 * one for an acquisition prospect somebody else owns, and two guarding the Lusha
 * feature flag — landed on Next's built-in "404 | This page could not be found":
 * black on white, no sidebar, no link back. Staff-facing, so unlike the portal's it
 * can afford to be helpful rather than deliberately vague; there is no
 * cross-tenant record to leak here, only rows this person is already allowed to
 * read.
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
