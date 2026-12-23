import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getCurrentUser } from "@/lib/session";
import { decideAccess } from "@/modules/access/feed";
import { SignInScreen } from "@brand/react/SignInScreen";
import { noAccessEntry, signInNotice } from "@brand/react/messages/signIn";
import { adminHome } from "@codefox/shared/access/directory.ts";
import { CodefoxByline, ProductLockup } from "@brand/react/Lockup";
import { codefoxAdminAnswering, shouldAutoStartCodefox } from "@codefox/shared/auth/codefox-client.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { hasFederatedSignIn } from "@codefox/shared/auth/sign-in-methods.ts";
import { signInDoor, signInDoors, workplaceJoin } from "@/modules/auth/sign-in-doors";
import { CodefoxSignInButton, GoogleSignInButton, MicrosoftSignInButton } from "./google-button";
import { PasswordForm } from "./password-form";
import { signInName } from "@/lib/portal-brand";
import { codefoxAuthConfig, env } from "@/config/env";

export const metadata = { title: "Sign in" };

/**
 * One key per `?error=` code the callbacks and `requireUser` send. `failed` is for an exception, not a
 * refusal.
 */
const SSO_ERROR_KEYS = {
  unverified_email: "ssoUnverifiedEmail",
  domain_not_allowed: "ssoDomainNotAllowed",
  tenant_not_allowed: "ssoTenantNotAllowed",
  account_disabled: "ssoAccountDisabled",
  access_revoked: "ssoAccessRevoked",
  no_grant: "ssoNoGrant",
  sso_unavailable: "ssoUnavailable",
  failed: "ssoFailed",
} as const;

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string; signed_out?: string; local?: string }>;
}) {
  const params = await searchParams;
  const { error, next: rawNext } = params;
  const next = safeReturnPath(rawNext);
  const user = await getCurrentUser();
  // Only an allowed session goes home: a person whose grant was revoked still holds a valid session, and
  // `requireUser` sends them here, so "/" would be an infinite redirect.
  if (user && (await decideAccess(user.id)).allow) redirect(next ?? "/");
  const doors = signInDoors();
  // With Codefox on, go straight to Admin, which signs back in a person it knows. The page is drawn only for
  // a refusal, a sign-out just done and the password door (`?local=1`), or while Admin does not answer, so
  // nobody is stranded.
  const issuer = doors.codefox ? codefoxAuthConfig()?.issuer : undefined;
  let adminDown = false;
  if (issuer && shouldAutoStartCodefox(doors.codefox, params)) {
    if (await codefoxAdminAnswering(issuer)) {
      redirect(next ? `/api/auth/codefox/start?next=${encodeURIComponent(next)}` : "/api/auth/codefox/start");
    }
    adminDown = true;
  }
  const t = await getTranslations("auth");
  // So the subtitle and the hint never point at a button this page does not draw.
  const door = signInDoor(doors);
  const join = workplaceJoin(doors);
  const name = await signInName();
  const messageKey =
    error && error in SSO_ERROR_KEYS ? SSO_ERROR_KEYS[error as keyof typeof SSO_ERROR_KEYS] : null;

  // `auth-screen` keeps the field lines Fennec's signed-out screens share (globals.css).
  return (
    <div className="auth-screen">
      <SignInScreen
        brand={<span className="flex flex-col items-center gap-2"><ProductLockup app="fennec" height={28} /><CodefoxByline className="h-3.5" /></span>}
        noAccess={noAccessEntry(error, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }), "fennec")}
        title={t("signInTitle")}
        intro={t("signInSubtitle", { door, name })}
        error={messageKey ? t(messageKey) : null}
        notice={signInNotice(params.signed_out, adminDown)}
        fox
      >
        {/*
         * With Codefox Admin configured it is the one federated door and the direct buttons go dark (their start
         * routes refuse too). Standalone, each door is drawn only when configured. The password form below is the
         * break-glass door and always stays.
         */}
        <div className="grid gap-3">
          {doors.codefox && <CodefoxSignInButton next={next} name={name} />}
          {doors.google && <GoogleSignInButton next={next} />}
          {doors.entra && <MicrosoftSignInButton next={next} />}
        </div>
        {/*
         * The caption describes the button above it. Google and Microsoft admit by domain, Microsoft also by a
         * listed directory, and with neither only the people the workspace knows.
         */}
        {hasFederatedSignIn(doors) && (
          <p className="mt-3 text-center text-xs text-muted-foreground">
            {join ? t(join.domains.length + join.tenants.length > 0 ? "workspaceOnly" : "invitedOnly", { door }) : t("codefoxOnly")}
          </p>
        )}
        <div className="text-start"><PasswordForm next={next} door={door} name={name} /></div>
      </SignInScreen>
    </div>
  );
}
