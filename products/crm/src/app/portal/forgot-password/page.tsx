import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { features } from "@/config/env";
import { portalOwnerName } from "@/lib/portal-brand";
import { getCurrentPartner } from "@/lib/portal-session";
import { PortalAuthShell } from "../_shell";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata = { title: "Reset your password" };

export default async function PortalForgotPasswordPage() {
  // A signed-in partner does not need a link emailed to them. No admissibility
  // caveat here: `getCurrentPartner` already applies P-1's three gates, so a
  // session that resolves at all is one that may proceed.
  if (await getCurrentPartner()) redirect("/portal");
  const [t, ownerName] = await Promise.all([getTranslations("portal"), portalOwnerName()]);
  return (
    <PortalAuthShell
      name={ownerName}
      title={t("forgotTitle")}
      // A server that sends no mail cannot send the link: say who can, rather than promise one (soft-launch test).
      subtitle={t(features.email() ? "forgotSubtitle" : "forgotNoMail")}
      footer={
        <p className="text-sm">
          <Link href="/portal/login" className="font-medium text-accent-700">
            {t("backToSignIn")}
          </Link>
        </p>
      }
    >
      {features.email() ? <ForgotPasswordForm /> : null}
    </PortalAuthShell>
  );
}
