import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { operatorDoorName } from "@codefox/shared/auth/sign-in-methods.ts";
import { GrowthLockup } from "@/components/shell/lockup";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
import { needsSetup, setupTokenMissing, setupTokenOk } from "@/lib/auth/bootstrap";
import { firstBoot } from "@/lib/auth/codefox";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { workspaceName } from "@/lib/settings/workspace";
import "../login/sign-in.css";

export const metadata: Metadata = { title: "First boot" };
// Per request: whether anybody exists yet changes once, after the build.
export const dynamic = "force-dynamic";

type Params = { error?: string | string[]; token?: string | string[]; name?: string | string[]; email?: string | string[] };
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/**
 * The password form opens only with the setup link's token. With Admin connected and the owner named, the first
 * sign-in sets Growth up and this page only sends people there.
 */
export default async function SetupPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const boot = firstBoot();
  if (!setupComesFirst(boot) || !(await needsSetup(getDb()))) redirect("/login");
  const brand = (
    <span className="growth-sign-in-brand">
      <GrowthLockup />
    </span>
  );

  if (boot.by === "no_owner") {
    return (
      <SignInScreen
        brand={brand}
        title="First boot"
        anchor="top"
        error={`Nobody is named as the first manager yet. Whoever runs the server names one in its settings, then that person signs in through ${operatorDoorName(workspaceName(""))}.`}
      />
    );
  }

  const token = one(params.token);
  if (!setupTokenOk(token)) {
    return (
      <SignInScreen
        brand={brand}
        title="First boot"
        anchor="top"
        intro={setupTokenMissing() ? undefined : `${HEAD.name} is waiting for its first manager. Open the setup link you were given.`}
        error={
          setupTokenMissing()
            ? "This server has no setup token yet, so the first account cannot be made. Whoever runs the server sets one in its settings."
            : params.error === "setup_token_required"
              ? "That setup link is not right. Open the exact link you were given."
              : null
        }
      />
    );
  }

  return (
    <SignInScreen
      brand={brand}
      title="First boot"
      anchor="top"
      intro={`Create the first account. Whoever owns it can manage ${HEAD.name}: invite the others and set their levels.`}
      error={
        params.error === "missing"
          ? "Fill in your name, email and password."
          : params.error === "password_length"
            ? `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.`
            : null
      }
    >
      <form method="post" action="/api/auth/setup">
        {token ? <input type="hidden" name="token" value={token} /> : null}
        <ScreenField label="Name" name="name" autoComplete="name" missing="Enter your name." defaultValue={one(params.name)} autoFocus />
        <ScreenField label="Email" name="email" type="email" autoComplete="email" defaultValue={one(params.email)} />
        <ScreenField label="Password" hint={`At least ${MIN_PASSWORD_LENGTH} characters.`} name="password" type="password" minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" />
        <ScreenField label="Repeat password" match="password" type="password" autoComplete="new-password" />
        <ScreenSubmit pendingLabel="Creating the account…">Create the first account</ScreenSubmit>
      </form>
    </SignInScreen>
  );
}
