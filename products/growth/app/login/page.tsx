import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { GrowthLockup } from "@/components/shell/lockup";
import { noAccessEntry, PASSWORD_REFUSALS, signInError, signInNotice } from "@/packages/brand/react/messages/signIn";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { decideAccess } from "@/lib/access/feed";
import { needsSetup } from "@/lib/auth/bootstrap";
import { codefoxDoorLabel, firstBoot, loginWaitsForSetup, signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { auth, HOME } from "@/lib/auth/kit";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import "./sign-in.css";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

type Params = { error?: string | string[]; next?: string | string[]; email?: string | string[]; signed_out?: string | string[]; local?: string | string[] };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const nextPath = safeReturnPath(typeof params.next === "string" ? params.next : undefined);
  // Only an allowed session goes on: a person Admin refused still holds a cookie, and sending them back on it
  // alone would loop between here and the page guard.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(nextPath ?? HOME);
  // On to /setup only where the first manager is made there, or nobody can be yet: where signing in through Admin
  // makes them, /setup sends people here, and both redirecting would loop.
  if (!user && loginWaitsForSetup(firstBoot()) && (await needsSetup(getDb()))) redirect("/setup");
  // With Admin's door on, go straight there. The page is drawn for a refusal, a sign-out just done, the password
  // door (`?local=1`), and while Admin is not answering.
  const login = await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  const code = typeof params.error === "string" ? params.error : undefined;
  const message = signInError(code, HEAD.name);
  const refused = code && PASSWORD_REFUSALS.includes(code) ? message : null;
  const doors = signInDoors();
  return (
    <SignInScreen
      brand={<span className="growth-sign-in-brand"><GrowthLockup /></span>}
      noAccess={noAccessEntry(code, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "growth")}
      error={refused ? null : message}
      notice={signInNotice(params.signed_out, login.adminDown)}
      sso={doors.codefox ? { href: nextPath ? `/api/auth/codefox/start?next=${encodeURIComponent(nextPath)}` : "/api/auth/codefox/start", label: codefoxDoorLabel() } : null}
      form={{ action: "/api/auth/login", next: nextPath ?? undefined, email: refused && typeof params.email === "string" ? params.email : undefined, refusal: refused }}
      footer={`New here? Ask someone who manages ${HEAD.name} to invite you.`}
      fox
      anchor="top"
    />
  );
}
