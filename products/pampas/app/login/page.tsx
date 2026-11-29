import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ProductLockup } from "@/packages/brand/react/Lockup";
import { decideAccess } from "@/lib/access/feed";
import { hasFederatedSignIn, operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { noAccessEntry, signInError, signInNotice } from "@/packages/brand/react/messages/signIn";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";
import { GoogleMark, MicrosoftMark } from "@/packages/brand/react/icons";

export const metadata: Metadata = { title: "Sign in" };

/** The suite's sign-in screen wearing Pampas' lockup, copy and routes. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string | string[];
    next?: string | string[];
    email?: string | string[];
    signed_out?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const { error, next, email } = params;
  const nextPath = typeof next === "string" ? next : undefined;

  // An already-signed-in user has no business on the sign-in screen, and the
  // `?next=` they arrived with is where they were headed — through the same
  // guard the password POST uses, so a hostile `next` cannot become an open
  // redirect here either. Only an *allowed* session goes on, though: a user
  // the console has revoked still holds a valid Pampas session, and
  // `requirePageUser` sends them here — so bouncing them back on the strength
  // of that cookie alone is an infinite redirect. Signing out is the way off
  // this page for them.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(safeReturnPath(nextPath) ?? "/forms");

  // Signed in once, signed in everywhere: with Codefox on, go straight to Admin, which sends a person it
  // already knows back signed in. The page is drawn only for a refusal, a sign-out just done, the password door
  // (`?local=1`), and while Admin is not answering (then with the password door and a notice saying so).
  const login = await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  const errorCode = typeof error === "string" ? error : undefined;
  // The suite's words for every refusal (`messages/signIn`): the password
  // door's `invalid` / `too_many` and the Codefox leg's reasons alike. None
  // echoes anything a provider said, and an unrecognised code reads as the
  // generic failure rather than rendering the caller's string.
  const message = signInError(errorCode, "Pampas Forms");
  // A refused password (`invalid`, `too_many`) comes back to the form itself:
  // the refusal drawn in it and focused on arrival, the address that was typed
  // kept, the password never. Every other code stays the screen's own notice.
  const refused = errorCode === "invalid" || errorCode === "too_many" ? message : null;
  // `signInDoors` (shared rule): Codefox Admin when configured, and then the
  // direct Google and Microsoft doors are dark; they show, side by side, only on an instance that has not
  // cut over (and the rollback if CODEFOX_AUTH_ISSUER is unset).
  const doors = signInDoors();
  const codefox = doors.codefox;
  const sso = hasFederatedSignIn(doors);

  return (
    <SignInScreen
      brand={<ProductLockup app="pampas" height={26} />}
      noAccess={noAccessEntry(errorCode, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }))}
      intro="Sign in to manage your Pampas Forms."
      error={refused ? null : message}
      notice={signInNotice(params.signed_out, login.adminDown)}
      sso={
        !sso
          ? null
          : codefox
            ? {
                href: nextPath ? `/api/auth/codefox/start?next=${encodeURIComponent(nextPath)}` : "/api/auth/codefox/start",
                label: operatorDoorLabel(orgName()),
              }
            : [
                ...(doors.google ? [{ href: "/api/auth/google/start", label: "Continue with Google", icon: <GoogleMark /> }] : []),
                ...(doors.entra
                  ? [{ href: "/api/auth/microsoft/start", label: "Continue with Microsoft", icon: <MicrosoftMark /> }]
                  : []),
              ]
      }
      form={{
        action: "/api/auth/login",
        next: nextPath,
        email: refused && typeof email === "string" ? email : undefined,
        refusal: refused,
      }}
      fox
      anchor="center"
    />
  );
}
