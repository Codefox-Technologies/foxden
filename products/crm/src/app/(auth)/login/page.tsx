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
 * Every explicit "you don't have access" state a sign-in flow can land on,
 * mapped to its own copy — see the `?error=` codes in
 * `api/integrations/google/callback/route.ts`, `api/auth/entra/callback`, and
 * `access_revoked` from `requireUser` in `lib/session.ts`. `failed` is the one
 * catch-all, for an exception rather than a refusal.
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
  // Where `requireUser` found them headed, carried on to the password form and
  // the Codefox start route. Validated here, and again by each route it reaches.
  const params = await searchParams;
  const { error, next: rawNext } = params;
  const next = safeReturnPath(rawNext);
  const user = await getCurrentUser();
  // Only an *allowed* session goes home. A user whose grant was revoked still
  // holds a valid Fennec session — `requireUser` sends them here, and sending
  // them back to "/" on the strength of that cookie alone is an infinite
  // redirect. Signing out is the way off this page for them.
  if (user && (await decideAccess(user.id)).allow) redirect(next ?? "/");
  const doors = signInDoors();
  // Signed in once, signed in everywhere (the suite rule, `shouldAutoStartCodefox`, as Corsac's page asks it):
  // with Codefox on, go straight to Admin, which sends a person it already knows back signed in. The page is
  // drawn only for a refusal (`error`), a sign-out just done (`signed_out`) and the password door (`?local=1`,
  // the way in while Admin is down). Only while Admin answers (`codefoxAdminAnswering`, a short look remembered for
  // a few seconds): with Admin down the page draws itself, as before, rather than strand the visitor.
  const issuer = doors.codefox ? codefoxAuthConfig()?.issuer : undefined;
  let adminDown = false;
  if (issuer && shouldAutoStartCodefox(doors.codefox, params)) {
    if (await codefoxAdminAnswering(issuer)) {
      redirect(next ? `/api/auth/codefox/start?next=${encodeURIComponent(next)}` : "/api/auth/codefox/start");
    }
    adminDown = true;
  }
  const t = await getTranslations("auth");
  // The one door the subtitle and the no-password hint name, so neither points
  // at a button this page does not draw.
  const door = signInDoor(doors);
  const join = workplaceJoin(doors);
  const name = await signInName();
  const messageKey =
    error && error in SSO_ERROR_KEYS ? SSO_ERROR_KEYS[error as keyof typeof SSO_ERROR_KEYS] : null;

  // The suite's sign-in card (packages/brand/react/SignInScreen.tsx, den canon v9): the lockup and
  // its byline, the title, the line under it and the refusal, as Corsac, Arctic and Culpeo draw them.
  // Fennec brings its own middle, the doors and the password form, which the card hosts as children.
  // `auth-screen` keeps the field lines Fennec's signed-out screens share (globals.css).
  return (
    <div className="auth-screen">
      <SignInScreen
        brand={<span className="flex flex-col items-center gap-2"><ProductLockup app="fennec" height={28} /><CodefoxByline className="h-3.5" /></span>}
        noAccess={noAccessEntry(error, adminHome({ CODEFOX_AUTH_ISSUER: env().CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN: env().CODEFOX_AUTH_ORIGIN }))}
        title={t("signInTitle")}
        intro={t("signInSubtitle", { door, name })}
        error={messageKey ? t(messageKey) : null}
        notice={signInNotice(params.signed_out, adminDown)}
        fox
      >
        {/* The doors are the suite rule (`signInDoors`): with Codefox Admin
            configured it is the one federated door — Admin offers Google and
            Microsoft itself and checks the grant — and the direct buttons go
            dark (their start routes refuse too). Standalone, the instance's
            own Google and Microsoft doors are drawn, each only when actually
            configured: a button whose start route can only answer
            `?error=sso_unavailable` teaches people that sign-in is broken.
            The password form below is the break-glass door and always stays. */}
        <div className="grid gap-3">
          {doors.codefox && <CodefoxSignInButton next={next} name={name} />}
          {doors.google && <GoogleSignInButton next={next} />}
          {doors.entra && <MicrosoftSignInButton next={next} />}
        </div>
        {/* The caption describes whichever button is actually above it. It
            used to be a two-way choice, which on an Entra-only instance put
            "Google sign-in is restricted to Codefox Workspace accounts"
            under a Microsoft button. Google and Microsoft admit alike: by
            domain, Microsoft also by a listed directory, and with neither
            only the people the workspace knows, so it says that. */}
        {hasFederatedSignIn(doors) && (
          <p className="mt-3 text-center text-xs text-muted-foreground">
            {join ? t(join.domains.length + join.tenants.length > 0 ? "workspaceOnly" : "invitedOnly", { door }) : t("codefoxOnly")}
          </p>
        )}
        {/* The form reads from its labels' edge, not the card's centred title. */}
        <div className="text-start"><PasswordForm next={next} door={door} name={name} /></div>
      </SignInScreen>
    </div>
  );
}
