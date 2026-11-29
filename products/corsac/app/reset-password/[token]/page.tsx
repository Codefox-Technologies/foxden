import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ScreenBrand } from "@/components/brand/BrandScreen";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { passwordResetTokens } from "@/lib/db/schema";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import ResetPasswordForm from "./ResetPasswordForm";

export const metadata: Metadata = { title: "Choose a new password" };

// A reset token is live until it is used or expires — never prerender or cache.
export const dynamic = "force-dynamic";

/**
 * Public password reset. The pre-flight below only decides which screen to
 * render; consumePasswordReset re-checks the token atomically when the form
 * is submitted, so a link that dies in between is refused there too. Unknown,
 * expired and already-used tokens all land on the SAME screen — nothing here
 * tells a prober which of the three they hit. The account's address is never
 * shown: unlike an invite, whoever holds this link may not be its owner.
 */
export default async function ResetPasswordPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const [live] = await db
    .select({ id: passwordResetTokens.id })
    .from(passwordResetTokens)
    .where(
      and(
        eq(passwordResetTokens.tokenHash, sha256Hex(token)),
        isNull(passwordResetTokens.usedAt),
        gt(passwordResetTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);

  if (!live) {
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="This reset link is no longer valid"
        intro="Reset links work once and stop working after an hour. Ask for a new one and use the most recent email."
        footer={<Link href="/forgot-password">Send a new link</Link>}
      />
    );
  }

  return (
    <SignInScreen
      anchor="top"
      brand={<ScreenBrand />}
      title="Choose a new password"
      intro="Pick a new password for your account. Then you go to the sign-in page, where you sign in with it."
    >
      <ResetPasswordForm token={token} minLength={MIN_PASSWORD_LENGTH} />
    </SignInScreen>
  );
}
