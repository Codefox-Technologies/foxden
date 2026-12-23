import type { Metadata } from "next";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { redirect } from "next/navigation";
import { currentPortalActorFromRequest as currentPortalActor } from "@/lib/portal/auth/current";
import { contactHasPassword } from "@/lib/portal/auth/page";
import { PortalScreen, portalPage } from "../PortalScreen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your sign-in", robots: { index: false, follow: false } };

const ERRORS: Record<string, string> = {
  reauth: "For your security, sign in again with an emailed link, then set your password within the hour.",
  password: "Use at least 12 characters, and not the password of your other account here.",
  passwords_off: "Passwords aren't available on this portal.",
};

export default async function PortalAccountPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const brand = await portalPage();
  const actor = await currentPortalActor();
  if (!actor) redirect("/portal/login");
  const sp = await searchParams;
  const has = await contactHasPassword(actor.principalId);
  return (
    <PortalScreen brand={brand} title="Your sign-in">
      <p className="fx-screen-body">Signed in as <strong>{actor.email}</strong>.</p>
      {sp.error && <p role="alert" className="fx-screen-alert">{ERRORS[sp.error] ?? ERRORS.password}</p>}
      {sp.saved && <p role="status" className="fx-screen-body">Your password is set.</p>}
      {sp.cleared && <p role="status" className="fx-screen-body">Your password is removed. Sign in with an emailed link.</p>}
      {brand.settings.passwordAllowed && (
        <form method="post" action="/portal/login/account/password">
          <ScreenField label={has ? "New password" : "Set a password (optional)"} name="password" type="password" autoComplete="new-password" minLength={12} />
          <ScreenSubmit pendingLabel="Saving…">{has ? "Change password" : "Set password"}</ScreenSubmit>
        </form>
      )}
      {has && (
        <form method="post" action="/portal/login/account/password">
          <input type="hidden" name="intent" value="clear" />
          <ScreenSubmit variant="secondary" pendingLabel="Removing…">Remove my password</ScreenSubmit>
        </form>
      )}
      <form method="post" action="/portal/login/logout" className="fx-screen-foot">
        <a href="/portal" className="fx-btn fx-btn-ghost fx-btn-sm">Back to the portal</a> <button className="fx-btn fx-btn-ghost fx-btn-sm" type="submit">Sign out</button>
      </form>
    </PortalScreen>
  );
}
