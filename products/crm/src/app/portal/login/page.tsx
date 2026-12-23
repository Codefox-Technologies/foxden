import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { portalOwnerLogo, portalOwnerName } from "@/lib/portal-brand";
import { getCurrentPartner } from "@/lib/portal-session";
import { PortalAuthShell } from "../_shell";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in" };

/**
 * The client's name and nothing else, never ours. One message: every explanatory state the staff screen
 * has would tell a stranger whether an address is a partner.
 */
export default async function PortalLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; ended?: string }>;
}) {
  if (await getCurrentPartner()) redirect("/portal");
  const [t, { done, ended }, ownerName, ownerLogo] = await Promise.all([
    getTranslations("portal"),
    searchParams,
    portalOwnerName(),
    portalOwnerLogo(),
  ]);

  return (
    <PortalAuthShell
      fox
      logo={ownerLogo}
      name={ownerName}
      welcome={{ title: t("welcomeTitle"), points: [t("welcome1"), t("welcome2"), t("welcome3")] }}
      title={t("signInTitle")}
      subtitle={t("signInSubtitle")}
      footer={
        <>
          <p className="text-sm">
            <Link href="/portal/forgot-password" className="font-medium text-accent-700">
              {t("forgotPassword")}
            </Link>
          </p>
          <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
            {t("accessByInvitation")}
          </p>
        </>
      }
    >
      {done === "password" ? (
        // Reached only by redeeming a live token, so it confirms nothing to a stranger who typed the URL.
        <p role="status" className="mt-6 rounded-xl border border-border border-l-2 border-l-[var(--fx-success)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("passwordSet")}
        </p>
      ) : ended === "1" ? (
        // From `requirePartner`, when a held cookie stopped resolving: one line for every reason.
        <p role="status" className="mt-6 rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("sessionEnded")}
        </p>
      ) : null}
      <SignInForm />
    </PortalAuthShell>
  );
}
