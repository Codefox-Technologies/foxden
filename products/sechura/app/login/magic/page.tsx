import { peekMagicLink } from "@/lib/auth/magic-link";
import { PRODUCT_NAME } from "@/lib/product";
import { AuthScreen } from "@/components/brand/AuthScreen";
import { ScreenSubmit } from "@/packages/brand/react/ScreenField";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

/**
 * Signing in is a deliberate POST, because scanners GET links. The page names the account the click signs
 * into, so a link someone else mailed you is visible as such. Not bound to the requesting browser on purpose:
 * people ask on a laptop and open the mail on a phone.
 */
export default async function MagicLinkPage({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  const email = token ? await peekMagicLink(token) : null;
  if (!email) {
    return (
      <AuthScreen title={`Sign in to ${PRODUCT_NAME}`} error="That sign-in link has expired or was already used.">
        <a className="fx-btn fx-btn-touch fx-screen-cta" href="/login">Ask for a new one</a>
      </AuthScreen>
    );
  }
  return (
    <AuthScreen title={`Sign in to ${PRODUCT_NAME}`}>
      <p className="fx-screen-body">You&rsquo;re about to sign in as <strong>{email}</strong>.</p>
      <p className="fx-screen-body">If that isn&rsquo;t your address, close this page: someone may be trying to sign you in to their account.</p>
      <form method="post" action="/api/auth/magic/verify">
        <input type="hidden" name="token" value={token} />
        <ScreenSubmit pendingLabel="Signing in…">Sign in as {email}</ScreenSubmit>
      </form>
    </AuthScreen>
  );
}
