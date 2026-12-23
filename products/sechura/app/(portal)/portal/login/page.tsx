import { mailConfigured } from "@/lib/email/transport";
import { ScreenField, ScreenSubmit } from "@/packages/brand/react/ScreenField";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import type { Metadata } from "next";
import { safePortalPath } from "@/lib/portal/auth/routes";
import { portalInSentence } from "@/lib/portal/words";
import { PortalScreen, portalPage } from "./PortalScreen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Client portal", robots: { index: false, follow: false } };

const ERRORS: Record<string, string> = {
  expired: "That sign-in link has expired or was already used. Ask for a new one below.",
  password: "That didn't work. After repeated failures, password sign-in pauses for 15 minutes.",
};

export default async function PortalLoginPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const brand = await portalPage();
  const sp = await searchParams;
  const next = safePortalPath(sp.next);
  return (
    <PortalScreen brand={brand} title={`Sign in to your ${portalInSentence(brand.settings.words)}`}>
      {sp.error && <p role="alert" className="fx-screen-alert">{ERRORS[sp.error] ?? ERRORS.expired}</p>}
      {!mailConfigured() ? <p className="fx-screen-body">{sp.sent ? MAIL_OFF_COPY : `Sign-in links aren’t set up here yet. Ask ${brand.firm} how to get in.`}</p> : <>
      {sp.sent
        ? <p role="status" className="fx-screen-body">If that address has access here, a sign-in link is on its way. It works once, for 15 minutes.</p>
        : <p className="fx-screen-body">Enter the email address {brand.firm} knows you by. We&rsquo;ll send you a link to sign in.</p>}
      <form method="post" action="/portal/login/request">
        {next && <input type="hidden" name="next" value={next} />}
        <ScreenField label="Email address" name="email" type="email" autoComplete="email" />
        <ScreenSubmit pendingLabel="Sending…">Email me a sign-in link</ScreenSubmit>
      </form>
      </>}
      {brand.settings.passwordAllowed && (
        <details className="fx-screen-foot wl-auth-details" open={sp.error === "password"}>
          <summary>Sign in with a password</summary>
          <form method="post" action="/portal/login/password">
            {next && <input type="hidden" name="next" value={next} />}
            <ScreenField label="Email address" name="email" type="email" autoComplete="username" />
            <ScreenField label="Password" name="password" type="password" autoComplete="current-password" />
            <ScreenSubmit pendingLabel="Signing in…">Sign in</ScreenSubmit>
          </form>
        </details>
      )}
    </PortalScreen>
  );
}
