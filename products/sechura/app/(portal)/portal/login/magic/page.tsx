import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { currentPortalActorFromRequest } from "@/lib/portal/auth/current";
import { peekPortalLink } from "@/lib/portal/auth/magic-link";
import { portalLoginPath, safePortalPath } from "@/lib/portal/auth/routes";
import { portalInSentence, portalShort } from "@/lib/portal/words";
import { PortalScreen, portalPage } from "../PortalScreen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Client portal", robots: { index: false, follow: false } };

/**
 * The emailed link lands here; signing in is a deliberate POST (scanners only GET). The page names
 * the address the click signs in as (a link someone else mailed you is visible as such) and, for
 * an address that is a contact at more than one account, asks which account to open.
 */
export default async function PortalMagicPage({ searchParams }: { searchParams: Promise<{ token?: string; error?: string; next?: string }> }) {
  const brand = await portalPage();
  const { token, error, next: rawNext } = await searchParams;
  const next = safePortalPath(rawNext);
  const link = token ? await peekPortalLink(token, brand.origin) : null;
  if (!link || !token) {
    // The email a client keeps coming back to: its link is spent, but they are often still signed in from it.
    const me = await currentPortalActorFromRequest();
    return (
      <PortalScreen brand={brand} title={`Sign in to your ${portalInSentence(brand.settings.words)}`}>
        <p role="alert" className="fx-screen-alert">That sign-in link has expired or was already used.</p>
        {me && <>
          <p className="fx-screen-body">You&rsquo;re still signed in as <strong>{me.email}</strong>, so you don&rsquo;t need a new one.</p>
          <a className="fx-btn fx-btn-primary fx-btn-touch fx-screen-cta" href={next ?? "/portal"}>Open your {portalShort(brand.settings.words)}</a>
        </>}
        <a className="fx-btn fx-btn-touch fx-screen-cta" href={portalLoginPath(next)}>Ask for a new one</a>
      </PortalScreen>
    );
  }
  // Come from elsewhere already signed in as this contact: nothing to confirm, and the link lapses unspent.
  const signedIn = next ? await currentPortalActorFromRequest() : null;
  if (next && signedIn && link.accounts.length === 1 && link.accounts[0]!.principalId === signedIn.principalId) redirect(next);
  const many = link.accounts.length > 1;
  return (
    <PortalScreen brand={brand} title={`Sign in to your ${portalInSentence(brand.settings.words)}`}>
      <p className="fx-screen-body">You&rsquo;re about to sign in as <strong>{link.email}</strong>.</p>
      {error === "choose" && <p role="alert" className="fx-screen-alert">Choose the account to open.</p>}
      <form method="post" action="/portal/login/verify">
        <input type="hidden" name="token" value={token} />
        {next && <input type="hidden" name="next" value={next} />}
        {many && (
          <fieldset className="fx-screen-field" style={{ border: 0, padding: 0 }}>
            <legend className="fx-label">Which account?</legend>
            {link.accounts.map((a) => (
              <label key={a.principalId} className="fx-label" style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="radio" name="account" value={a.principalId} required />
                {a.accountName}
              </label>
            ))}
          </fieldset>
        )}
        <ScreenSubmit pendingLabel="Signing in…">Sign in as {link.email}</ScreenSubmit>
      </form>
      <p className="fx-screen-foot">If that isn&rsquo;t your address, close this page: someone may be trying to sign you in to their account.</p>
    </PortalScreen>
  );
}
