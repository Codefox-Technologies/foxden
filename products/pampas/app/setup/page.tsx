import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ProductLockup } from "@/packages/brand/react/Lockup";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { needsSetup, setupTokenMissing, setupTokenOk } from "@/lib/auth/bootstrap";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import { firstBoot } from "@/lib/auth/codefox";
import { db } from "@/lib/db/client";
import { Fox } from "@/packages/brand/react/Fox";
import { GoogleMark, MicrosoftMark } from "@/packages/brand/react/icons";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { isSetupErrorCode } from "./rules";
import { SetupForm } from "./SetupForm";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "First boot" };

/** First boot on the suite's sign-in screen: Pampas' lockup, and its own middle for each way in. */
export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[]; token?: string | string[] }>;
}) {
  const { error, next, token } = await searchParams;
  const nextPath = typeof next === "string" ? next : undefined;

  // Past first boot this form can only ever 403 — `POST /api/auth/setup`
  // refuses once the instance has users. Gate on the same fact rather than on
  // a session: it sends a signed-in admin away *and* stops a signed-out
  // visitor filling in a form that cannot succeed. /login is the destination
  // for both — it forwards an already-signed-in user home from there, and it
  // carries the same `?next=` this page would have posted.
  // Nor with Admin connected: its first sign-in, whoever's it is, sets Pampas up (`firstBoot`).
  const boot = firstBoot();
  if (!setupComesFirst(boot) || !(await needsSetup(db))) {
    redirect(nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login");
  }

  const brand = <ProductLockup app="pampas" height={26} />;
  // Every screen that can only wait (no owner named, no token, no link) has the fox listening for whoever comes.
  const listening = (
    <div className="mt-2 flex justify-center">
      <Fox moment="waiting" size={44} />
    </div>
  );

  if (boot.by !== "password") {
    const door = boot.door === "codefox" ? operatorDoorName(orgName()) : boot.door === "google" ? "Google" : "Microsoft";
    const start = boot.door === "google" ? "/api/auth/google/start" : "/api/auth/microsoft/start";
    return (
      <SignInScreen brand={brand} title="First boot" anchor="center" fox={boot.by === "sign_in"}>
        {boot.by === "sign_in" ? (
          <>
            <p className="fx-screen-body">
              Pampas Forms is waiting for its first manager, {boot.owner}. Sign in with {door} as {boot.owner} to become
              it. No password is needed.
            </p>
            <a href={start} className="fx-btn fx-btn-primary fx-btn-touch fx-screen-cta">
              {boot.door === "google" && <GoogleMark />}
              {boot.door === "entra" && <MicrosoftMark />}
              Continue with {door}
            </a>
          </>
        ) : (
          <>
            <p role="alert" className="fx-screen-alert">
              This instance signs in with {door}, and nobody is named as its first manager yet. Whoever runs the server
              names the first manager&rsquo;s email address in the server&rsquo;s settings and restarts Pampas; then that
              person signs in with {door}.
            </p>
            {listening}
          </>
        )}
      </SignInScreen>
    );
  }

  // The password first boot opens only with the setup link (`/setup?token=…`, PAMPAS_SETUP_TOKEN).
  const setupToken = typeof token === "string" ? token : undefined;
  if (!setupTokenOk(setupToken)) {
    return (
      <SignInScreen brand={brand} title="First boot" anchor="center">
        {setupTokenMissing() ? (
          <p role="alert" className="fx-screen-alert">
            This instance has no setup token, so nobody can create its first manager yet. Whoever runs the server sets
            a setup token in the server&rsquo;s settings, restarts Pampas, then opens /setup?token=&hellip; with that value.
          </p>
        ) : (
          <>
            {error === "setup_token_required" ? (
              <p role="alert" className="fx-screen-alert">
                That setup link isn&rsquo;t right. Open the exact link you were given.
              </p>
            ) : null}
            <p className="fx-screen-body">Pampas Forms is waiting for its first manager. Open the setup link you were given.</p>
          </>
        )}
        {listening}
      </SignInScreen>
    );
  }

  // A refusal the route named lands under its field (app/setup/rules.ts); anything else is the screen's alert.
  const refused = isSetupErrorCode(error) ? error : undefined;
  return (
    <SignInScreen
      brand={brand}
      title="First boot"
      anchor="center"
      intro="Create the manager account for Pampas Forms."
      error={error && !refused ? "Setup failed. Check your details and try again." : null}
    >
      <SetupForm
        next={nextPath}
        token={setupToken}
        limits={{ min: MIN_PASSWORD_LENGTH, max: MAX_PASSWORD_LENGTH }}
        refused={refused}
      />
    </SignInScreen>
  );
}
