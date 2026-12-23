import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import SignInBrand from "@/app/components/SignInBrand";
import { decideAccess } from "@/lib/access/feed";
import { signInDoors } from "@/lib/auth/codefox";
import { currentUser } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";
import { noAccessEntry, signInNotice } from "@/packages/brand/react/messages/signIn";
import { postAuthUrl } from "@/lib/auth/request-guard";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { signInError } from "./errors";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[]; signed_out?: string | string[] }>;
}) {
  const params = await searchParams;
  const { error, next } = params;
  const nextPath = typeof next === "string" ? next : undefined;

  // `?next=` goes through the same guard the password POST uses, so it cannot become an open redirect. Only an allowed
  // session goes on: a user Foxden Admin has revoked still holds a valid Cape session, and `requirePageUser` sends them
  // here, so bouncing them back on that cookie alone is an infinite redirect.
  const user = await currentUser();
  if (user && (await decideAccess(user.id)).allow) redirect(postAuthUrl(nextPath ?? null));

  // With Codefox on, go straight to Admin. The page is drawn only for a refusal, a sign-out just done, the password
  // door (`?local=1`), and while Admin is not answering.
  const login = await auth.codefoxLoginState(params);
  if (login.start) redirect(login.start);

  const message = signInError(typeof error === "string" ? error : undefined);
  return (
    <SignInScreen
      brand={<SignInBrand />}
      noAccess={noAccessEntry(typeof error === "string" ? error : undefined, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "cape")}
      intro="Sign in to take calls."
      error={message}
      notice={signInNotice(params.signed_out, login.adminDown)}
      sso={
        signInDoors().codefox
          ? {
              href: nextPath ? `/api/auth/codefox/start?next=${encodeURIComponent(nextPath)}` : "/api/auth/codefox/start",
              label: operatorDoorLabel(orgName()),
            }
          : null
      }
      form={{ action: "/api/auth/login", next: nextPath }}
    />
  );
}
