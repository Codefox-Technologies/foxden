"use client";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { operatorDoorLabel } from "@codefox/shared/auth/sign-in-methods.ts";
import { ArcticLockup, Byline } from "@/components/Logo";
import { useBrand } from "@/components/Providers";
import { Button } from "@brand/react/controls";
import { GoogleMark, MicrosoftMark } from "@brand/react/icons";
import { SignInScreen } from "@brand/react/SignInScreen";
import { signInPrompt } from "@/lib/signin-providers";
import { signInReturnPath } from "@/lib/signin-return";
import { ssoProvenance, type SsoIdentity } from "@/lib/sso-identity";
import { withBasePath } from "@codefox/shared/http/base-path";

const ERROR_MESSAGES: Record<string, string> = {
  // No "ask an admin" tail: the footer names a real address when one is set,
  // and the prompt still carries the fallback sentence when one is not. This
  // string is the refusal — the one screen state where a dead end is worst.
  AccessDenied: "That account isn't approved yet.",
  OAuthAccountNotLinked: "This email is already linked to another sign-in method.",
  Configuration: "Sign-in isn't configured yet. Ask someone who can manage Arctic.",
  CodefoxAuth: "Central sign-in didn't complete. Please try again.",
  MicrosoftAuth: "Microsoft sign-in didn't complete. Please try again.",
};

/** The providers `auth.config.ts` registered for this box. */
export interface Providers {
  google: boolean;
  /** Microsoft Entra ID: a link to its own leg, not an Auth.js provider. */
  entra?: boolean;
  oidc: boolean;
  /** Central sign-in through Codefox Auth — a link, not an Auth.js provider. */
  codefox: boolean;
}

/** Who is vouching, and who to write to — see `lib/sso-identity.ts`. */
interface Props {
  providers: Providers;
  /** Whose name the Codefox door carries (`signInOperator`). */
  operator?: string | null;
  sso: SsoIdentity;
  /** `ARCTIC_ADMISSION=members`: only invited addresses get in. */
  inviteOnly?: boolean;
  /** The Auth.js provider id the single sign-on button signs in with (`oidcProviderId`). */
  oidcProviderId?: "oidc" | "auth0";
  /**
   * Start the single sign-on door as soon as the page loads, as if its button
   * were pressed (`AUTH_OIDC_AUTO_START=on`, decided by the page). Someone
   * already signed in to the identity provider comes straight back signed in.
   */
  autoStart?: boolean;
}

/**
 * The line under the card: which directory is about to be asked, and the way
 * out when it says no. Both are omitted when this install has nothing true to
 * say, so a zero-config box renders exactly the screen it always did.
 *
 * It is the card's foot (`SignInScreen`'s `footer`, one `<p>`), so its two
 * sentences are block spans rather than paragraphs of their own.
 */
function provenanceFooter(sso: SsoIdentity) {
  const provenance = ssoProvenance(sso);
  if (!provenance && !sso.supportEmail) return undefined;
  return (
    <>
      {provenance && <span className="block">{provenance}</span>}
      {sso.supportEmail && (
        <span className={provenance ? "mt-1 block" : "block"}>
          Need access?{" "}
          {/* Underlined at rest, not on hover: against the muted sentence around
              it the accent alone is 1.03:1, so colour is the ONLY thing marking
              this as a link (WCAG 1.4.1, technique F73). The decoration pattern
              is the house one from components/MeetingView.tsx. The focus recipe
              is the Button's, verbatim: a bare anchor otherwise draws the
              browser's amber square outline 40px below the button's blue
              rounded ring, on the same card. Long addresses break rather than
              run past the card edge: browsers never break after a dot, so a
              hyphen-free address is one unbreakable token. */}
          <a
            href={`mailto:${sso.supportEmail}`}
            className="rounded-sm break-words text-accent-ink underline decoration-accent-ink/40 underline-offset-2 outline-none hover:decoration-accent-ink focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
          >
            {sso.supportEmail}
          </a>
        </span>
      )}
    </>
  );
}

function SignInInner(props: Props) {
  const searchParams = useSearchParams();
  return <SignInCard {...props} errorParam={searchParams.get("error")} callbackUrl={signInReturnPath(searchParams)} />;
}

/**
 * The SSO-only screen, on the suite's `SignInScreen`. The card, brand block,
 * title, intro and foot are the library's; the middle is Arctic's own, through
 * the `children` slot, because Google and OIDC are Auth.js providers whose
 * sign-in is a CSRF-bearing `signIn()` call rather than the link the
 * component's `sso` doors draw. So the doors stay buttons, named as before.
 *
 * `pending` is the Suspense fallback: the same card with the same buttons,
 * disabled, so hydration swaps nothing that has a size.
 */
function SignInCard({
  providers,
  operator,
  sso,
  inviteOnly = false,
  oidcProviderId = "oidc",
  autoStart = false,
  errorParam,
  callbackUrl,
  pending = false,
}: Props & { errorParam: string | null; callbackUrl: string; pending?: boolean }) {
  const brand = useBrand();
  const [busy, setBusy] = useState<string | null>(null);
  const errorMessage = errorParam
    ? ERROR_MESSAGES[errorParam] ?? "Sign-in failed. Please try again."
    : null;
  // An unexpected code is not printed: this screen is member-facing, and den
  // gate G4 keeps raw identifiers off it. Support still has it in the address
  // bar (`?error=`) and in the server log of the callback that sent it.

  const [inlineError, setInlineError] = useState<string | null>(null);

  const handleSignIn = async (provider: "google" | "oidc" | "auth0") => {
    setBusy(provider);
    setInlineError(null);
    try {
      // signIn can resolve with { error } without navigating (e.g. the
      // provider callback failed before the redirect happened). Read the
      // response so the button doesn't just re-enable with no explanation.
      const res = await signIn(provider, { callbackUrl: withBasePath(callbackUrl), redirect: false });
      if (res?.error) {
        setInlineError(ERROR_MESSAGES[res.error] ?? "Sign-in failed. Please try again.");
      } else if (res?.url) {
        window.location.assign(res.url);
        return;
      }
    } catch (err) {
      console.error("signIn failed", err);
      setInlineError("Sign-in failed. Please try again.");
    } finally {
      setBusy(null);
    }
  };

  // The same CSRF-bearing signIn() the button makes, once. Never beside an
  // error: a refusal is drawn, not retried into a loop.
  const started = useRef(false);
  useEffect(() => {
    if (!autoStart || pending || errorParam || started.current) return;
    started.current = true;
    void handleSignIn(oidcProviderId);
    // handleSignIn is recreated each render; the ref makes this run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, pending, errorParam, oidcProviderId]);

  // Whose account a person is being asked for. An install wired to a platform's
  // own OIDC provider has no Google account to name; telling those people to
  // use one is the fastest way to have them ask an admin for the wrong thing.
  // The second sentence is a dead end unless somebody is named. When
  // `SUPPORT_EMAIL` is set the footer carries a real address instead, and
  // repeating "ask an admin" above it would say the same thing twice.
  const who = signInPrompt(providers, operator);
  // Invite-only boxes say what access means there: an invitation for the
  // exact address, which is what an admin needs to be asked for.
  const ask = inviteOnly ? "Ask a manager to invite the address you sign in with." : "Ask a manager if you need access.";
  const prompt = sso.supportEmail ? who : `${who} ${ask}`;
  const disabled = pending || busy !== null;

  return (
    <SignInScreen
      // The shipped ARCTIC · MEET lockup with the canon byline device below it:
      // byline, never the anchor wordmark. The same block as the password
      // door's screens (PasswordScreens.tsx), so the two doors are one card.
      brand={
        <>
          <ArcticLockup height={36} />
          <Byline />
        </>
      }
      title={`Sign in to ${brand.name}`}
      intro={prompt}
      error={inlineError ?? errorMessage}
      fox
      footer={provenanceFooter(sso)}
    >
      {providers.google && (
        <Button
          variant="primary"
          size="touch"
          className="fx-screen-cta"
          disabled={disabled}
          onClick={() => handleSignIn("google")}
        >
          <GoogleMark />
          Continue with Google
        </Button>
      )}
      {providers.entra && (
        <Button
          // Same weight rule as the doors below: primary alone, secondary
          // under Google. A plain navigation, like the Codefox door: the leg
          // is the suite's Entra flow, not an Auth.js provider.
          variant={providers.google ? "secondary" : "primary"}
          size="touch"
          className="fx-screen-cta"
          disabled={disabled}
          onClick={() => {
            setBusy("entra");
            window.location.assign(
              withBasePath(`/api/auth/microsoft/start?callbackUrl=${encodeURIComponent(callbackUrl)}`),
            );
          }}
        >
          <MicrosoftMark />
          Continue with Microsoft
        </Button>
      )}
      {providers.oidc && (
        <Button
          // Primary when it is the only way in; secondary when it sits under
          // the Google or Microsoft button, so they don't compete for the same weight.
          variant={providers.google || providers.entra ? "secondary" : "primary"}
          size="touch"
          className="fx-screen-cta"
          disabled={disabled}
          onClick={() => handleSignIn(oidcProviderId)}
        >
          Continue with single sign-on
        </Button>
      )}
      {providers.codefox && (
        <Button
          // Same weight rule as the OIDC door: primary alone, secondary under another
          // button. A plain navigation rather than `signIn()`: the leg is
          // not an Auth.js provider, and its start route does the redirect.
          variant={providers.google || providers.entra || providers.oidc ? "secondary" : "primary"}
          size="touch"
          className="fx-screen-cta"
          disabled={disabled}
          onClick={() => {
            setBusy("codefox");
            window.location.assign(
              withBasePath(`/api/auth/codefox/start?callbackUrl=${encodeURIComponent(callbackUrl)}`),
            );
          }}
        >
          {operatorDoorLabel(operator)}
        </Button>
      )}
    </SignInScreen>
  );
}

export default function SignInForm({ providers, operator, sso, inviteOnly, oidcProviderId, autoStart }: Props) {
  // useSearchParams requires a Suspense boundary at the page root.
  return (
    <Suspense
      fallback={
        <SignInCard
          providers={providers}
          operator={operator}
          sso={sso}
          inviteOnly={inviteOnly}
          oidcProviderId={oidcProviderId}
          errorParam={null}
          callbackUrl="/"
          pending
        />
      }
    >
      <SignInInner
        providers={providers}
        operator={operator}
        sso={sso}
        inviteOnly={inviteOnly}
        oidcProviderId={oidcProviderId}
        autoStart={autoStart}
      />
    </Suspense>
  );
}
