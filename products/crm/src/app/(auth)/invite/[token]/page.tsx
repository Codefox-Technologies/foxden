import { headers } from "next/headers";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { inviteLinkEmail, passwordIsTheDoor } from "@/modules/auth/onboarding";
import { acceptInviteAction } from "../../actions";
import { onboardingAllowed } from "../../_onboarding/rate";
import { PasswordSetupForm } from "../../_onboarding/password-setup-form";
import { LinkRefused, OnboardingShell } from "../../_onboarding/shell";

export const metadata = { title: "Join your team" };

/**
 * An invitation link (Settings → People hands it over on an instance whose
 * only door is the password): the invitee chooses a name and a password and
 * lands as the role the invitation carries (`acceptInviteWithPassword`). Once
 * a sign-in provider is configured the invitation is claimed by signing in
 * through it instead, so the link sends them to the sign-in page. This GET
 * only reads, rate-limited like the submit.
 */
export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  if (!passwordIsTheDoor()) redirect("/login");
  const { token } = await params;
  const t = await getTranslations("auth");
  const email = onboardingAllowed(clientIp(await headers())) ? await inviteLinkEmail(db, token) : null;
  if (!email) return <LinkRefused reason={t("inviteRefused")} />;
  return (
    <OnboardingShell title={t("inviteTitle")} subtitle={t("inviteSubtitle", { email })}>
      <PasswordSetupForm action={acceptInviteAction} token={token} min={MIN_PASSWORD_LENGTH} max={MAX_PASSWORD_LENGTH} />
    </OnboardingShell>
  );
}
