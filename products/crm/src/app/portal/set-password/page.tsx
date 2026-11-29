import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { portalOwnerName } from "@/lib/portal-brand";
import { PortalAuthShell } from "../_shell";
import { SetPasswordForm } from "./set-password-form";

export const metadata = { title: "Set your password" };

/**
 * Where an invite link lands (PRD P-1).
 *
 * The token is not checked on this GET. Validating it here would either consume
 * it — breaking single use for anyone who opens the mail twice — or tell an
 * anonymous visitor whether a token is live, which is the one fact the flow
 * exists to keep quiet. It is checked once, at submit, inside the same UPDATE
 * that burns it.
 *
 * Which is why the way to sign in sits under the card: a partner whose
 * password is already set comes back through the mail, because its link is
 * the only address they were ever given, and lands here again.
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
      // An invite lands here: the first screen a new partner ever sees.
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
