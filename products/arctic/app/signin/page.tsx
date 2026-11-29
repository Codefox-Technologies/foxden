import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { codefoxAdminAnswering, shouldAutoStartCodefox } from "@codefox/shared/auth/codefox-client";
import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { auth } from "@/auth";
import SignInForm from "./SignInForm";
import { admissionMode, appBase, codefoxIssuer, oidcAutoStart, oidcProviderId } from "@/lib/deployment";
import { orgBrand } from "@/lib/org-brand";
import { signInOperator, signInProviders } from "@/lib/signin-providers";
import { signInReturnPath } from "@/lib/signin-return";
import { ssoIdentityFromSettings } from "@/lib/sso-identity-server";
import { hasAnyUser, peekInvite, peekReset } from "@/lib/password-accounts";
import { KEPT_COOKIE, keptFields } from "@/lib/password-routes";
import { arcticSetupTokenMissing, arcticSetupTokenOk } from "@/lib/setup-token";
import {
  DeadLinkScreen,
  InviteScreen,
  PasswordSignIn,
  passwordError,
  ResetScreen,
  SetupClosedScreen,
  SetupScreen,
} from "./PasswordScreens";
import { withBasePath } from "@codefox/shared/http/base-path";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import type { SsoEntry } from "@brand/react/SignInScreen";

export const metadata: Metadata = { title: "Sign in" };

/**
 * Server shell for the sign-in screen: the page decides which buttons exist and
 * whose directory they reach, because only the server can see `AUTH_GOOGLE_ID` /
 * `AUTH_OIDC_ID` / `AUTH_OIDC_ISSUER`. The form itself stays a client
 * component (it needs `useSearchParams` and `signIn`).
 *
 * Read per request, not per build: the root layout is `force-dynamic`, which is
 * what lets a prebuilt image pick up an operator's env at boot — the same
 * reason `brand()` is runtime env rather than `NEXT_PUBLIC_*`. Per request also
 * means an admin's change in Settings lands on the next load rather than the
 * next deploy, which is the point of resolving through the settings store.
 *
 * It also sends an already-signed-in visitor straight back out — this page is
 * excluded from the middleware matcher, so it is the one route that renders
 * with no session check of its own. There is no revoked-but-valid session to
 * strand here the way there is in the den products: `jwt` returns null for a
 * denied user, so a session that exists at all is one that may proceed.
 */
export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (await auth()) {
    // Where the sign-in would have landed them: a plain `/`, or the MCP
    // authorization request that parked here while they signed in. Never back
    // to this page — `callbackUrl` is caller-supplied, and `/signin` is the one
    // same-origin value that would loop for ever.
    const target = signInReturnPath(new URLSearchParams(flatten(await searchParams)), appBase() || undefined);
    redirect(target === "/signin" || target.startsWith("/signin?") ? "/" : target);
  }
  const providers = signInProviders();
  const params = Object.fromEntries(flatten(await searchParams));
  // Not on a box with Arctic's password door on: that door is the default screen there (break-glass).
  // Signed in once, signed in everywhere (the suite rule, `shouldAutoStartCodefox`, as Corsac's page asks it):
  // with Codefox on, go straight to Admin, which sends a person it already knows back signed in. The page is
  // drawn for a refusal (`error`), a sign-out just done (`signed_out`), the password door (`?local=1`, the way in
  // while Admin is down), and for the links a person must read: an invitation, a reset, the first-run setup
  // link and the note that a password was set. Only while Admin answers (`codefoxAdminAnswering`, a short look
  // remembered for a few seconds): with Admin down the page draws itself, as before, rather than strand the visitor.
  const link = params.invite || params.reset || params.setup || params.notice;
  const issuer = codefoxIssuer();
  if (!link && !providers.password && issuer && shouldAutoStartCodefox(providers.codefox, params) && (await codefoxAdminAnswering(issuer))) {
    redirect(`/api/auth/codefox/start?callbackUrl=${encodeURIComponent(signInReturnPath(new URLSearchParams(params), appBase() || undefined))}`);
  }
  const operator = signInOperator((await orgBrand()).orgName);
  // The password door's screens (`PasswordScreens.tsx`), when it is on.
  // `?method=sso` is the way from them to the SSO buttons on a box that has
  // both; a box with no password door renders exactly what it always did.
  if (providers.password && params.method !== "sso") {
    const error = passwordError(params.error);
    // What a refused form typed that is not a secret, so it is not lost
    // (lib/password-routes.ts `refuse`). Only read beside an error.
    // The path each form refuses back to, so a value kept for one form is
    // never read into another (the invite route's `back`, the setup route's).
    // The setup route refuses back to its own link, so the first-run form keeps what was typed.
    const back = params.invite
      ? `/signin?invite=${encodeURIComponent(params.invite)}`
      : params.setup
        ? `/signin?setup=${encodeURIComponent(params.setup)}`
        : "/signin";
    const kept = error ? keptFields((await cookies()).get(KEPT_COOKIE)?.value, back) : {};
    if (params.invite) {
      const invite = await peekInvite(params.invite);
      return invite ? (
        <InviteScreen
          token={params.invite}
          email={invite.email}
          error={error}
          name={kept.name}
          ssoHref={providers.google || providers.entra || providers.oidc || providers.codefox ? withBasePath("/signin?method=sso") : null}
        />
      ) : (
        <DeadLinkScreen kind="invite" />
      );
    }
    if (params.reset) {
      const reset = await peekReset(params.reset);
      return reset ? (
        <ResetScreen token={params.reset} email={reset.email} error={error} />
      ) : (
        <DeadLinkScreen kind="reset" />
      );
    }
    if (!(await hasAnyUser())) {
      // First run opens only with the setup link (`/signin?setup=<token>`, ARCTIC_SETUP_TOKEN): whoever reaches a fresh
      // box first must not become its admin. A wrong token is not echoed and not kept.
      if (!arcticSetupTokenOk(params.setup)) {
        return <SetupClosedScreen missing={arcticSetupTokenMissing()} wrong={params.error === "setup_token"} />;
      }
      return (
        <SetupScreen
          error={error}
          errorCode={params.error}
          email={kept.email}
          name={kept.name}
          token={params.setup}
        />
      );
    }
    const next = signInReturnPath(new URLSearchParams(params), appBase() || undefined);
    return (
      <PasswordSignIn
        error={error}
        notice={params.notice === "password_set" ? "Your password is set. Sign in with it." : null}
        next={next}
        sso={ssoEntry(providers, next, operator)}
      />
    );
  }
  return (
    <SignInForm
      providers={providers}
      operator={operator}
      sso={ssoIdentityFromSettings()}
      inviteOnly={admissionMode() === "members"}
      oidcProviderId={oidcProviderId()}
      // The OIDC door's version of the Codefox rule above: the same pages are
      // still drawn (a refusal, `signed_out`, `?local=1`, a link to read).
      autoStart={!link && !providers.password && !providers.codefox && providers.oidc && oidcAutoStart() && shouldAutoStartCodefox(true, params)}
    />
  );
}

/**
 * The SSO entries above the password form, on a box with both. Codefox Auth's
 * and Microsoft's start routes are plain links; Google and OIDC are Auth.js
 * providers that need a CSRF-bearing POST, so their entry is the existing SSO
 * screen. Google and Microsoft carry their marks (`provider`).
 */
function ssoEntry(
  providers: ReturnType<typeof signInProviders>,
  next: string,
  operator: string | null,
): SsoEntry[] | null {
  if (providers.codefox) {
    return [{ href: withBasePath(`/api/auth/codefox/start?callbackUrl=${encodeURIComponent(next)}`), label: operatorDoorLabel(operator) }];
  }
  const doors: SsoEntry[] = [];
  if (providers.google || providers.oidc) {
    const googleOnly = providers.google && !providers.oidc;
    doors.push({
      href: withBasePath(`/signin?method=sso&callbackUrl=${encodeURIComponent(next)}`),
      label: googleOnly ? "Continue with Google" : "Continue with single sign-on",
      ...(googleOnly ? { icon: <GoogleMark /> } : {}),
    });
  }
  if (providers.entra) {
    doors.push({
      href: withBasePath(`/api/auth/microsoft/start?callbackUrl=${encodeURIComponent(next)}`),
      label: "Continue with Microsoft",
      icon: <MicrosoftMark />,
    });
  }
  return doors.length ? doors : null;
}

/** Auth.js's params are single-valued; a repeated key keeps its first value. */
function flatten(params: Record<string, string | string[] | undefined>): [string, string][] {
  return Object.entries(params).flatMap(([key, value]) => {
    const first = Array.isArray(value) ? value[0] : value;
    return first === undefined ? [] : [[key, first] as [string, string]];
  });
}
