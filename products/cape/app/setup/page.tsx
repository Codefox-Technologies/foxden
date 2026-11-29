import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { loginPathWithReturn } from "@codefox/shared/auth/return-path.ts";
import { operatorDoorLabel, operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import SignInBrand from "@/app/components/SignInBrand";
import { needsSetup, setupTokenMissing, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { setupError } from "@/app/login/errors";
import { orgName } from "@/lib/config/org";
import { db } from "@/lib/db/client";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";

export const metadata: Metadata = { title: "First boot" };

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
  // visitor filling in a form that cannot succeed.
  if (!(await needsSetup(db))) {
    redirect(loginPathWithReturn(nextPath));
  }
  const boot = firstBoot();
  if (boot.by !== "password") {
    const start = nextPath ? `/api/auth/codefox/start?next=${encodeURIComponent(nextPath)}` : "/api/auth/codefox/start";
    const door = operatorDoorName(orgName());
    return (
      <SignInScreen brand={<SignInBrand />} title="First boot">
          {boot.by === "sign_in" ? (
            <>
              <p className="fx-screen-body">
                This instance is waiting for the person who will manage Cape first, {boot.owner}. Sign in with {door} as {boot.owner}: that
                makes their account and your organisation&rsquo;s tenant, client and first queue. No password is
                needed.
              </p>
              <a className="fx-btn fx-btn-primary fx-btn-touch fx-screen-cta" href={start}>
                {operatorDoorLabel(orgName())}
              </a>
            </>
          ) : (
            <p role="alert" className="fx-screen-alert">
              This instance signs in with {door}, and nobody is named as its first manager yet. Whoever runs the server
              sets SEED_OWNER_EMAIL to the address of the person who will manage Cape first and restarts Cape (foxden restart --product cape); then that person signs in
              with {door}.
            </p>
          )}
      </SignInScreen>
    );
  }
  // Stage 11 P0e (D36): with CAPE_SETUP_TOKEN set, only the setup link (`/setup?token=…`) draws the form.
  const setupToken = typeof token === "string" ? token : undefined;
  if (!setupTokenOk(setupToken)) {
    return (
      <SignInScreen brand={<SignInBrand />} title="First boot">
          {/* Review F5: F3's production refusal (no token configured) says what the operator must do; a wrong or
              missing token says so, rather than the same line again. */}
          {setupTokenMissing() ? (
            <p role="alert" className="fx-screen-alert">
              This instance has no setup token, so nobody can create its first manager yet. Whoever runs the server sets
              CAPE_SETUP_TOKEN, restarts Cape (foxden restart --product cape), then opens /setup?token=… with that value.
            </p>
          ) : (
            <>
              {error === "setup_token_required" ? (
                <p role="alert" className="fx-screen-alert">That setup link isn’t right. Open the exact link you were given.</p>
              ) : null}
              <p className="fx-screen-body">This instance is waiting for its first manager. Open the setup link you were given.</p>
            </>
          )}
      </SignInScreen>
    );
  }

  return (
    <SignInScreen brand={<SignInBrand />} title="First boot" intro="Create the manager account for this instance."
      error={error ? setupError(typeof error === "string" ? error : undefined) : null}>
        {/* The sign-in screen's own form grammar (SignInScreen.tsx): a label holding its field, then the full-width submit. */}
        <form method="post" action="/api/auth/setup">
          {nextPath ? <input type="hidden" name="next" value={nextPath} /> : null}
          {setupToken ? <input type="hidden" name="token" value={setupToken} /> : null}
          <label className="fx-label fx-screen-field">
            Name
            <input className="fx-input fx-input-touch" name="name" autoComplete="name" required />
          </label>
          <label className="fx-label fx-screen-field">
            Email
            <input className="fx-input fx-input-touch" name="email" type="email" autoComplete="email" required />
          </label>
          <label className="fx-label fx-screen-field">
            Password
            <input className="fx-input fx-input-touch" name="password" type="password" autoComplete="new-password" minLength={12} required />
          </label>
          <button className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" type="submit">
            Create manager
          </button>
        </form>
    </SignInScreen>
  );
}
