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
 * Ask for a reset link, on the suite's sign-in card like /login and /invite;
 * the form posts to a route handler rather than a server
 * action so it gets the same `isSameOrigin` + per-IP guard the other two
 * unauthenticated credential endpoints have.
 *
 * The confirmation screen names no account: it is the SAME sentence whether
 * the address has an account or not, so this page cannot be used to find out
 * who is on the instance.
 */
export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ sent?: string }>;
}) {
  // No password door (the playground), so no password to reset: back to the way in there is.
  if (!signInDoors().password) redirect("/login");
  // Somebody who is signed in does not need a link emailed to them. Gated on
  // the same *allowed* session /login uses, deliberately: a user the console
  // has revoked is exactly who might still need to reset a password, and they
  // keep this page.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect("/documents");

  const { sent } = await searchParams;

  // No mail service: a reset link cannot reach anyone, so never ask for an address and then say "Check your
  // email". This names no account either, only how the server is set up.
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
    // A status, not an intro: it is the answer to the form just sent.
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
