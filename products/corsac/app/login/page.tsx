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

/** The password path is also the break-glass one, so it is never behind the SSO flag. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; reset?: string; next?: string; email?: string; signed_out?: string }>;
}) {
  const params = await searchParams;
  const { error, reset, next: rawNext, email } = params;
  // Validated here, and again by each route it reaches.
  const next = safeReturnPath(rawNext);

  // Only an allowed session goes home. A user the console has revoked still holds a valid session and
  // `requirePageUser` sends them here, so sending them back would be an infinite redirect.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(next ?? "/documents");

  // With Codefox on, go straight to Admin. The page is drawn only for a refusal, a sign-out just done, the
  // password door (`?local=1`), a password just reset, and while Admin is not answering.
  const login = reset ? { start: null, adminDown: false } : await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  // The password form's refusals are one sentence for an unknown address, a wrong password, a deactivated
  // account and an agent alike.
  const doors = signInDoors();
  const codefox = doors.codefox;
  const sso = hasFederatedSignIn(doors);
  const refused = error && PASSWORD_REFUSALS.includes(error) ? signInError(error, PRODUCT, { passwordReset: true }) : null;

  return (
    <SignInScreen
      anchor="top"
      noAccess={noAccessEntry(error, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "corsac")}
      brand={<ScreenBrand />}
      notice={
        reset
          ? "Your password has been changed. Sign in with the new one."
          : signInNotice(params.signed_out, login.adminDown)
      }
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
      // The address is kept after a refusal; the password never is.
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
