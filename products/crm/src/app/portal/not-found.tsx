import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { portalOwnerName } from "@/lib/portal-brand";
import { PortalAuthShell } from "./_shell";

/**
 * A 404 inside the portal (PRD P-2), outside the signed-in frame. A signed-in
 * partner asking for a referral that is not theirs, or for an address that is
 * not a portal screen, meets `(signed-in)/not-found.tsx` instead, in the frame.
 *
 * It says the same thing as a genuinely missing record and names nothing they
 * asked for — a 403, or a message quoting the id, would confirm the record
 * exists, which is the leak the scoping law exists to prevent.
 */
export default async function PortalNotFound() {
  const [t, name] = await Promise.all([getTranslations("portal"), portalOwnerName()]);
  return (
    <PortalAuthShell name={name} title={t("notFoundTitle")} subtitle={t("notFoundBody")}>
      <Link href="/portal" className="mt-6 inline-block text-sm font-medium text-accent-700">
        {t("backToPortal")}
      </Link>
    </PortalAuthShell>
  );
}
