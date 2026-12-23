import { headers } from "next/headers";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { setupLinkOwner } from "@/modules/auth/onboarding";
import { setupAction } from "../../actions";
import { onboardingAllowed } from "../../_onboarding/rate";
import { PasswordSetupForm } from "../../_onboarding/password-setup-form";
import { LinkRefused, OnboardingShell } from "../../_onboarding/shell";

export const metadata = { title: "Set up your workspace" };

/**
 * This GET only reads whether the link would work, rate-limited like the submit; the submit checks again
 * inside the write that consumes it.
 */
export default async function SetupPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await getTranslations("auth");
  const owner = onboardingAllowed(clientIp(await headers())) ? await setupLinkOwner(db, token) : null;
  if (!owner) return <LinkRefused reason={t("setupRefused")} />;
  return (
    <OnboardingShell title={t("setupTitle")} subtitle={t("setupSubtitle", { email: owner })}>
      <PasswordSetupForm action={setupAction} token={token} min={MIN_PASSWORD_LENGTH} max={MAX_PASSWORD_LENGTH} />
    </OnboardingShell>
  );
}
