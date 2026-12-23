import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ScreenBrand } from "@/components/brand/BrandScreen";
import { decideAccess } from "@/lib/access/feed";
import { signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { mailIsOff } from "@/lib/config/env";

export const metadata: Metadata = { title: "Reset your password" };

/**
 * The form posts to a route handler, not a server action, for its `isSameOrigin` and per-IP guard. The
 * confirmation is the same sentence whether or not the address has an account, so this page cannot tell who is
 * on the instance.
 */
export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string }>;
}) {
  if (!signInDoors().password) redirect("/login");
  // Gated on the same allowed session /login uses: a user the console has revoked might still need to reset a
  // password, and keeps this page.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect("/documents");

  const { sent } = await searchParams;

  // No mail service: a reset link cannot arrive, so never ask for an address and then say "Check your email".
  if (mailIsOff()) {
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="Reset your password"
        notice={`${MAIL_OFF_COPY} A reset link cannot be emailed from this server. Ask whoever runs it to set up mail, or to reset your password for you.`}
        footer={<Link href="/login">Go to sign in</Link>}
      />
    );
  }

  if (sent) {
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="Check your email"
        notice="If that address has an account here, a link to choose a new password is on its way. The link works once and expires in an hour."
        footer={<Link href="/login">Go to sign in</Link>}
      />
    );
  }

  return (
    <SignInScreen
      anchor="top"
      brand={<ScreenBrand />}
      title="Reset your password"
      intro="Enter the email address you sign in with and we will send you a link to choose a new password."
    >
      <form method="post" action={withBasePath("/api/auth/forgot-password")}>
        <ScreenField label="Email" name="email" type="email" autoComplete="email" autoFocus />
        <ScreenSubmit pendingLabel="Sending the link…">Send reset link</ScreenSubmit>
      </form>
    </SignInScreen>
  );
}
