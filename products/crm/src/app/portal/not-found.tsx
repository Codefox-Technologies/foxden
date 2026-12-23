import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { portalOwnerName } from "@/lib/portal-brand";
import { PortalAuthShell } from "./_shell";

/**
 * Says the same as a genuinely missing record and names nothing they asked for: a 403, or quoting the id,
 * would confirm the record exists.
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
