import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { decideAccess } from "@/lib/access/feed";
import { codefoxDoorName, firstBoot, loginWaitsForSetup, signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";
import { noAccessEntry, signInNotice } from "@/packages/brand/react/messages/signIn";
import { LOGIN_EMAIL_COOKIE, loginRefusal } from "@/lib/auth/login-words";
import { needsSetup } from "@/lib/auth/provision";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { LoginForm } from "@/components/login/LoginForm";
import { SignInScreen, type SsoEntry } from "@/packages/brand/react/SignInScreen";
import { GoogleMark, MicrosoftMark } from "@/packages/brand/react/icons";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[]; signed_out?: string | string[] }>;
}) {
  const params = await searchParams;
  const { error, next } = params;
  const nextPath = safeReturnPath(typeof next === "string" ? next : undefined);
  // Only an allowed session goes on: a person Admin revoked still holds a cookie, and bouncing them
  // back on it alone would loop between here and the page guard.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(nextPath ?? "/");
  if (!user && loginWaitsForSetup(firstBoot()) && (await needsSetup(getDb()))) redirect("/setup");
  // Signed in once, signed in everywhere: with Codefox on, go straight to Admin, which sends a person it
  // already knows back signed in. The page is drawn only for a refusal, a sign-out just done, the password door
  // (`?local=1`), and while Admin is not answering (then with the password door and a notice saying so).
  const login = await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  const doors = signInDoors();
  const withNext = (href: string) => (nextPath ? `${href}?next=${encodeURIComponent(nextPath)}` : href);
  const sso: SsoEntry[] = [
    ...(doors.codefox ? [{ href: withNext("/api/auth/codefox/start"), label: `Continue with ${codefoxDoorName()}` }] : []),
    ...(doors.google ? [{ href: withNext("/api/auth/google/start"), label: "Continue with Google", icon: <GoogleMark /> }] : []),
    ...(doors.entra ? [{ href: withNext("/api/auth/microsoft/start"), label: "Continue with Microsoft", icon: <MicrosoftMark /> }] : []),
  ];
  const code = typeof error === "string" ? error : undefined;
  // The address a wrong password came back with (the route keeps it in a short cookie, never the URL).
  const email = code ? (await cookies()).get(LOGIN_EMAIL_COOKIE)?.value : undefined;
  return (
    <SignInScreen
      brand={<span className="lib-lockup lib-lockup-shipped"><ProductLockup app="library" height={26} ground="light" /><CodefoxByline ground="light" className="lib-byline" /></span>}
      noAccess={noAccessEntry(code, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "library")}
      intro="Sign in to your organisation's library."
      error={code ? loginRefusal(code, sso.map((door) => door.label)) : null}
      notice={signInNotice(params.signed_out, login.adminDown)}
      sso={sso}
      // No reset form: a password is set from a link a manager sends, so the screen says who to ask, unless a wrong
      // password's refusal above has just said it.
      footer={code === "invalid" ? undefined : "Forgotten your password, or not invited yet? Ask a manager of your library for a link."}
      fox
    >
      <LoginForm action="/api/auth/login" next={nextPath ?? undefined} email={email} refused={Boolean(code)} />
    </SignInScreen>
  );
}
