import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ScreenBrand } from "@/components/brand/BrandScreen";
import { decideAccess } from "@/lib/access/feed";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { hasFederatedSignIn, operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";
import { PASSWORD_REFUSALS, noAccessEntry, signInError, signInNotice } from "@/packages/brand/react/messages/signIn";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";
import { GoogleMark, MicrosoftMark } from "@/packages/brand/react/icons";

export const metadata: Metadata = { title: "Sign in" };

const PRODUCT = "Corsac Sign";

/**
 * The way in. Two of them: Google and Microsoft (or Codefox Admin) for the estate, a
 * password for everyone else — and the password path is also the break-glass
 * one, so it is never behind the SSO flag. The screen itself is the suite's
 * (`SignInScreen`); what is Corsac's is the lockup, the copy and the routes.
 */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; reset?: string; next?: string; email?: string; signed_out?: string }>;
}) {
  const params = await searchParams;
  const { error, reset, next: rawNext, email } = params;
  // Where the page guard found them headed (`?next=`), carried on to the
  // password form and the Codefox start route. Validated here, and again by
  // each route it reaches.
  const next = safeReturnPath(rawNext);

  // An already-signed-in user has no business on the sign-in screen. Only an
  // *allowed* session goes home, though: a user the console has revoked still
  // holds a valid Corsac session, and `requirePageUser` sends them here — so
  // bouncing them back on the strength of that cookie alone is an infinite
  // redirect. Signing out is the way off this page for them.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(next ?? "/documents");

  // Signed in once, signed in everywhere: with Codefox on, go straight to Admin, which sends a person it
  // already knows back signed in. The page is drawn only for a refusal, a sign-out just done, the password door
  // (`?local=1`), a password just reset, and while Admin is not answering (then saying so).
  const login = reset ? { start: null, adminDown: false } : await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  // `signInDoors` (shared rule): Codefox Admin when configured, and then the
  // direct Google and Microsoft doors are dark; they show, side by side, only on an instance that has not
  // cut over (and the rollback if CODEFOX_AUTH_ISSUER is unset).
  const doors = signInDoors();
  const codefox = doors.codefox;
  const sso = hasFederatedSignIn(doors);
  // The words are the suite's (`messages/signIn`). The password form's own
  // refusals (one sentence for an unknown address, a wrong password, a
  // deactivated account and an agent alike, 0010 and 0033) are drawn inside
  // the form below; every other reason above it.
  const refused = error && PASSWORD_REFUSALS.includes(error) ? signInError(error, PRODUCT, { passwordReset: true }) : null;

  return (
    <SignInScreen
      anchor="top"
      noAccess={noAccessEntry(error, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }))}
      brand={<ScreenBrand />}
      notice={
        reset
          ? "Your password has been changed. Sign in with the new one."
          : signInNotice(params.signed_out, login.adminDown)
      }
      // A password refusal is drawn in the form (below); with no password form it has nowhere else to go.
      error={error && (!refused || !doors.password) ? signInError(error, PRODUCT) : null}
      sso={
        !sso
          ? null
          : codefox
            ? {
                href: withBasePath(next ? `/api/auth/codefox/start?next=${encodeURIComponent(next)}` : "/api/auth/codefox/start"),
                label: operatorDoorLabel(orgName()),
              }
            : [
                ...(doors.google
                  ? [{ href: withBasePath("/api/auth/google/start"), label: "Sign in with Google", icon: <GoogleMark /> }]
                  : []),
                ...(doors.entra
                  ? [{ href: withBasePath("/api/auth/microsoft/start"), label: "Sign in with Microsoft", icon: <MicrosoftMark /> }]
                  : []),
              ]
      }
      // No password form where the password door is dark (the playground). A
      // refused password comes back to the form with the address kept and the
      // refusal focused in it; the password is never kept.
      form={
        doors.password
          ? {
              action: withBasePath("/api/auth/login"),
              next: next ?? undefined,
              email: refused && typeof email === "string" ? email : undefined,
              refusal: refused,
            }
          : undefined
      }
      footer={
        <>
          {doors.password && (
            <>
              <Link href="/forgot-password">Forgot your password?</Link>
              <br />
            </>
          )}
          <Link href="/trust">Trust and subprocessors</Link>
        </>
      }
      fox
    />
  );
}
