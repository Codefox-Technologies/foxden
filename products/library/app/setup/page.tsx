import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { FirstBootProvider } from "@codefox/shared/auth/first-owner.ts";
import { codefoxDoorName, firstBoot } from "@/lib/auth/codefox";
import { needsSetup, setupTokenMissing } from "@/lib/auth/provision";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";

export const metadata: Metadata = { title: "Set up" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  token: "That setup token is not right.",
  password: "Use a password of at least 12 characters, and a real email address.",
};

/**
 * First boot. With a door that proves an address (Codefox, Google, Microsoft), the first admin is whoever signs
 * in through it as `SEED_OWNER_EMAIL`, and this page only says so; with none, the first account made
 * here becomes the admin of the organisation its address belongs to.
 */
export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string; token?: string }> }) {
  if (!(await needsSetup(getDb()))) redirect("/login");
  // `token` is the setup link `foxden init`'s hand-over prints: it fills the field, and the post still checks it.
  const { error, token } = await searchParams;
  const door = firstBoot();
  const tokenNeeded = Boolean(env().LIBRARY_SETUP_TOKEN);
  const doorName = (d: FirstBootProvider) => (d === "codefox" ? codefoxDoorName() : d === "google" ? "Google" : "Microsoft");

  return (
    <main className="fx-screen">
      <section className="fx-card fx-screen-card">
        <div className="fx-screen-brand"><span className="lib-lockup lib-lockup-shipped"><ProductLockup app="library" height={26} ground="light" /><CodefoxByline ground="light" className="lib-byline" /></span></div>
        <h1 className="fx-screen-title">Set up Vulpes Library</h1>
        {door.by === "sign_in" && (
          <>
            <p className="fx-screen-body">Sign in with {doorName(door.door)} as {door.owner} to become this library&apos;s first manager.</p>
            <a className="fx-btn fx-btn-touch fx-btn-primary fx-screen-cta" href="/login">Go to sign in</a>
          </>
        )}
        {door.by === "no_owner" && (
          <p className="fx-screen-body">
            Nobody can become the first manager yet. Set SEED_OWNER_EMAIL to the address that should, restart Vulpes, then sign in with {doorName(door.door)} as that address.
          </p>
        )}
        {door.by === "password" && setupTokenMissing() && (
          <p className="fx-screen-body">Set LIBRARY_SETUP_TOKEN in this instance&apos;s environment and restart it, then enter that token here to make the first manager.</p>
        )}
        {door.by === "password" && !setupTokenMissing() && (
          <>
            <p className="fx-screen-body">The first account manages this library: its people, its spaces and its settings. Everyone else is invited afterwards.</p>
            {error && ERRORS[error] && <p role="alert" className="fx-screen-alert">{ERRORS[error]}</p>}
            <form method="post" action="/api/auth/setup">
              <label className="fx-label fx-screen-field">
                Your name
                <input className="fx-input fx-input-touch" name="name" autoComplete="name" required />
              </label>
              <label className="fx-label fx-screen-field">
                Email
                <input className="fx-input fx-input-touch" name="email" type="email" autoComplete="email" required />
              </label>
              <label className="fx-label fx-screen-field">
                Password
                <input className="fx-input fx-input-touch" name="password" type="password" autoComplete="new-password" minLength={12} required aria-describedby="setup-password-hint" />
                <span id="setup-password-hint" className="fx-hint">At least 12 characters.</span>
              </label>
              {tokenNeeded && (
                <label className="fx-label fx-screen-field">
                  Setup token
                  <input className="fx-input fx-input-touch" name="token" type="password" autoComplete="off" required defaultValue={typeof token === "string" ? token : undefined} />
                </label>
              )}
              <button type="submit" className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit">Create the manager account</button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}
