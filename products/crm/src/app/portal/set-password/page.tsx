import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { portalOwnerName } from "@/lib/portal-brand";
import { PortalAuthShell } from "../_shell";
import { SetPasswordForm } from "./set-password-form";

export const metadata = { title: "Set your password" };

/**
 * The token is not checked on this GET: that would either consume it or tell a visitor whether it is live.
 * It is checked once, at submit, inside the UPDATE that burns it. A partner whose password is already set
 * comes back through the same link, so the way to sign in sits under the card.
 */
export default async function PortalSetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  const [t, ownerName] = await Promise.all([getTranslations("portal"), portalOwnerName()]);

  return (
    <PortalAuthShell
      name={ownerName}
      welcome={{ title: t("welcomeTitle"), points: [t("welcome1"), t("welcome2"), t("welcome3")] }}
      title={t("setPasswordTitle")}
      subtitle={t("setPasswordSubtitle")}
      footer={
        <p className="text-sm">
          <Link href="/portal/login" className="font-medium text-accent-700">
            {t("backToSignIn")}
          </Link>
        </p>
      }
    >
      {token ? (
        <SetPasswordForm token={token} />
      ) : (
        <p className="mt-6 rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("linkMissing")}{" "}
          <Link href="/portal/forgot-password" className="font-medium text-accent-700">
            {t("requestNewLink")}
          </Link>
        </p>
      )}
    </PortalAuthShell>
  );
}
