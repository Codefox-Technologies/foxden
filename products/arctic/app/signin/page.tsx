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
import { noAccessEntry } from "@brand/react/messages/signIn";
import { SignInScreen, type SsoEntry } from "@brand/react/SignInScreen";
import { adminHome } from "@codefox/shared/access/directory";
import { ArcticLockup, Byline } from "@/components/Logo";

export const metadata: Metadata = { title: "Sign in" };

/**
 * A server shell, because only the server sees which providers are configured; per request, so a change in
 * Settings lands on the next load. The proxy does not cover this page, so it checks the session itself.
 */
export default async function SignIn({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (await auth()) {
    // Never back to this page: `callbackUrl` is the caller's, and `/signin` would loop for ever.
    const target = signInReturnPath(new URLSearchParams(flatten(await searchParams)), appBase() || undefined);
    redirect(target === "/signin" || target.startsWith("/signin?") ? "/" : target);
  }
  const providers = signInProviders();
  const params = Object.fromEntries(flatten(await searchParams));
  // With Codefox on, go straight to Admin. The page is drawn for a refusal, a sign-out just done, `?local=1`
  // (the way in while Admin is down) and the links a person must read. Not on a box with the password door, and
  // not while Admin is down.
  const link = params.invite || params.reset || params.setup || params.notice;
  const issuer = codefoxIssuer();
  if (!link && !providers.password && issuer && shouldAutoStartCodefox(providers.codefox, params) && (await codefoxAdminAnswering(issuer))) {
    redirect(`/api/auth/codefox/start?callbackUrl=${encodeURIComponent(signInReturnPath(new URLSearchParams(params), appBase() || undefined))}`);
  }
  const noAccess = providers.codefox && params.error === "AccessDenied" ? noAccessEntry("refused", adminHome(process.env), "recall") : null;
  if (noAccess) return <SignInScreen brand={<><ArcticLockup height={36} /><Byline /></>} noAccess={noAccess} />;
  const operator = signInOperator((await orgBrand()).orgName);
  if (providers.password && params.method !== "sso") {
    const error = passwordError(params.error);
    // What a refused form typed that is not a secret. Kept only for the form that was refused, never read into
    // another.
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
      // First run opens only with the setup link: whoever reaches a fresh box first must not become its admin. A
      // wrong token is not echoed and not kept.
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
      autoStart={!link && !providers.password && !providers.codefox && providers.oidc && oidcAutoStart() && shouldAutoStartCodefox(true, params)}
    />
  );
}

/**
 * Codefox Auth and Microsoft are plain links; Google and OIDC need a CSRF-bearing POST, so their entry is the
 * SSO screen.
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

function flatten(params: Record<string, string | string[] | undefined>): [string, string][] {
  return Object.entries(params).flatMap(([key, value]) => {
    const first = Array.isArray(value) ? value[0] : value;
    return first === undefined ? [] : [[key, first] as [string, string]];
  });
}
