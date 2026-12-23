import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import { ScreenBrand } from "@/components/brand/BrandScreen";
import { MIN_PASSWORD_LENGTH, needsSetup, setupTokenMissing, setupTokenOk } from "@/lib/auth";
import { firstBoot } from "@/lib/auth/codefox";
import { db } from "@/lib/db/client";
import { GoogleMark, MicrosoftMark } from "@/packages/brand/react/icons";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { withBasePath } from "@codefox/shared/http/base-path.ts";
import { orgName } from "@/lib/config/org";

export const metadata: Metadata = { title: "First boot" };

/**
 * Per request: prerendered, it would ask the database at build time, where there is none, and freeze an answer
 * that changes after first boot.
 */
export const dynamic = "force-dynamic";

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; token?: string | string[]; name?: string | string[]; email?: string | string[] }>;
}) {
  const { error, token, name, email } = await searchParams;
  // Gated on the instance having users, not on a session: past first boot `POST /api/auth/setup` can only
  // refuse. With Admin connected the first sign-in sets Corsac up (`firstBoot`).
  const boot = firstBoot();
  if (!setupComesFirst(boot) || !(await needsSetup(db))) redirect("/login");

  if (boot.by !== "password") {
    const door = boot.door === "codefox" ? operatorDoorName(orgName()) : boot.door === "google" ? "Google" : "Microsoft";
    if (boot.by !== "sign_in") {
      return (
        <SignInScreen
          anchor="top"
          brand={<ScreenBrand />}
          title="First boot"
          error={`This instance signs in with ${door}, and nobody is named as its first manager yet. Whoever runs the server sets SEED_OWNER_EMAIL to the first manager’s address and restarts Corsac; then that person signs in with ${door}.`}
        />
      );
    }
    // Not the card's `sso` entry: that draws an "or" before a password form, and there is none here.
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="First boot"
        intro={`This Corsac Sign instance is waiting for its first manager, ${boot.owner}. Sign in with ${door} as ${boot.owner} to become it. No password is needed.`}
      >
        <a
          className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit"
          href={withBasePath(boot.door === "google" ? "/api/auth/google/start" : "/api/auth/microsoft/start")}
        >
          {boot.door === "google" && <GoogleMark />}
          {boot.door === "entra" && <MicrosoftMark />}
          {`Sign in with ${door}`}
        </a>
      </SignInScreen>
    );
  }

  const setupToken = typeof token === "string" ? token : undefined;
  if (!setupTokenOk(setupToken)) {
    if (setupTokenMissing()) {
      return (
        <SignInScreen
          anchor="top"
          brand={<ScreenBrand />}
          title="First boot"
          error="This instance has no setup token, so nobody can create its first manager yet. Whoever runs the server sets CORSAC_SETUP_TOKEN, restarts Corsac, then opens /setup?token=… with that value."
        />
      );
    }
    return (
      <SignInScreen
        anchor="top"
        brand={<ScreenBrand />}
        title="First boot"
        intro="This instance is waiting for its first manager. Open the setup link you were given."
        error={error === "setup_token_required" ? "That setup link isn’t right. Open the exact link you were given." : null}
      />
    );
  }

  return (
    <SignInScreen
      anchor="top"
      brand={<ScreenBrand />}
      title="First boot"
      intro="Create the manager account for this Corsac Sign instance."
      error={
        error === "missing"
          ? "Fill in your name, email and password."
          : error === "password_short"
            ? `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`
            : null
      }
    >
      <form method="post" action={withBasePath("/api/auth/setup")}>
        {setupToken ? <input type="hidden" name="token" value={setupToken} /> : null}
        <ScreenField label="Name" name="name" autoComplete="name" missing="Enter your name." defaultValue={typeof name === "string" ? name : undefined} autoFocus />
        <ScreenField label="Email" name="email" type="email" autoComplete="email" defaultValue={typeof email === "string" ? email : undefined} />
        <ScreenField
          label="Password"
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
          name="password"
          type="password"
          minLength={MIN_PASSWORD_LENGTH}
          autoComplete="new-password"
        />
        <ScreenField label="Repeat password" match="password" type="password" autoComplete="new-password" />
        <ScreenSubmit pendingLabel="Creating the manager…">Create manager</ScreenSubmit>
      </form>
    </SignInScreen>
  );
}
