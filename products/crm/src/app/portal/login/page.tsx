import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { portalOwnerLogo, portalOwnerName } from "@/lib/portal-brand";
import { getCurrentPartner } from "@/lib/portal-session";
import { PortalAuthShell } from "../_shell";
import { SignInForm } from "./sign-in-form";

export const metadata = { title: "Sign in" };

/**
 * The partner's sign-in screen (PRD P-6).
 *
 * The client's name and nothing else: no Fennec mark, no CRM chrome, no mention
 * of the product a partner has never used and will never see, and — since this
 * is a portal the client runs, not one we run for them — no mention of us
 * either. A partner's relationship is with the client, so the client's name is
 * what greets them.
 *
 * One form, one button, one message. Every explanatory state the staff screen
 * has — "this account uses Google", "your account is disabled" — is absent by
 * design: each of them tells a stranger whether an address is a partner.
 */
export default async function PortalLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string; ended?: string }>;
}) {
  // An already-signed-in partner has no business on the sign-in screen.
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
        // Reached only by redeeming a live token, so it confirms nothing to a
        // stranger who simply typed the URL.
        <p role="status" className="mt-6 rounded-xl border border-border border-l-2 border-l-[var(--fx-success)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("passwordSet")}
        </p>
      ) : ended === "1" ? (
        // From `requirePartner`, when a held cookie stopped resolving: one line
        // for every reason, so it says nothing about which one it was.
        <p role="status" className="mt-6 rounded-xl border border-border border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("sessionEnded")}
        </p>
      ) : null}
      <SignInForm />
    </PortalAuthShell>
  );
}
