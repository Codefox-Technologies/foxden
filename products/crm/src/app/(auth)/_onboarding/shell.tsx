import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SignInScreen } from "@brand/react/SignInScreen";
import { CodefoxByline, ProductLockup } from "@brand/react/Lockup";

/**
 * The frame both password onboarding links share (`modules/auth/onboarding.ts`):
 * the suite's sign-in card (`SignInScreen`), as the sign-in page draws it, so a
 * person meets the same lockup, card and type they will sign in on afterwards.
 * The link's own form is the card's middle.
 */
export async function OnboardingShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="auth-screen">
      <SignInScreen brand={<span className="flex flex-col items-center gap-2"><ProductLockup app="fennec" height={28} /><CodefoxByline className="h-3.5" /></span>} title={title} intro={subtitle} fox>
        <div className="text-start">{children}</div>
      </SignInScreen>
    </div>
  );
}

/** A link that cannot be used: one neutral sentence and the way to sign-in. Never says wrong, expired or used. */
export async function LinkRefused({ reason }: { reason: string }) {
  const t = await getTranslations("auth");
  return (
    <OnboardingShell title={t("linkRefusedTitle")} subtitle={reason}>
      <p className="mt-6 text-sm">
        <Link href="/login" className="font-medium text-accent-700">
          {t("goToSignIn")}
        </Link>
      </p>
    </OnboardingShell>
  );
}
