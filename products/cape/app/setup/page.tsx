import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { loginPathWithReturn } from "@codefox/shared/auth/return-path.ts";
import { operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import SignInBrand from "@/app/components/SignInBrand";
import { needsSetup, setupTokenMissing, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { setupError } from "@/app/login/errors";
import { orgName } from "@/lib/config/org";
import { db } from "@/lib/db/client";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { PHONE } from "@/lib/place-names";

export const metadata: Metadata = { title: "First boot" };

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[]; token?: string | string[] }>;
}) {
  const { error, next, token } = await searchParams;
  const nextPath = typeof next === "string" ? next : undefined;

  // Past first boot this form can only ever 403, so gate on the same fact rather than on a session. Nor with Admin
  // connected: its first sign-in sets Cape up (`firstBoot`).
  const boot = firstBoot();
  if (!setupComesFirst(boot) || !(await needsSetup(db))) {
    redirect(loginPathWithReturn(nextPath));
  }
  if (boot.by !== "password") {
    const door = operatorDoorName(orgName());
    return (
      <SignInScreen brand={<SignInBrand />} title="First boot">
        <p role="alert" className="fx-screen-alert">
          This instance signs in with {door}, and nobody is named as its first manager yet. Whoever runs the server
          sets SEED_OWNER_EMAIL to the address of the person who will manage {PHONE} first and restarts {PHONE} (foxden restart --product cape); then that person signs in
          with {door}.
        </p>
      </SignInScreen>
    );
  }
  // With CAPE_SETUP_TOKEN set, only the setup link (`/setup?token=…`) draws the form.
  const setupToken = typeof token === "string" ? token : undefined;
  if (!setupTokenOk(setupToken)) {
    return (
      <SignInScreen brand={<SignInBrand />} title="First boot">
          {setupTokenMissing() ? (
            <p role="alert" className="fx-screen-alert">
              This instance has no setup token, so nobody can create its first manager yet. Whoever runs the server sets
              CAPE_SETUP_TOKEN, restarts {PHONE} (foxden restart --product cape), then opens /setup?token=… with that value.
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
