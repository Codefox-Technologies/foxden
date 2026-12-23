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
  // No "ask an admin" here: the footer names an address when one is set, and the prompt says it when none is.
  AccessDenied: "That account isn't approved yet.",
  OAuthAccountNotLinked: "This email is already linked to another sign-in method.",
  Configuration: "Sign-in isn't configured yet. Ask someone who can manage Arctic.",
  CodefoxAuth: "Central sign-in didn't complete. Please try again.",
  MicrosoftAuth: "Microsoft sign-in didn't complete. Please try again.",
};

interface Providers {
  google: boolean;
  /** Microsoft Entra ID: a link to its own route, not an Auth.js provider. */
  entra?: boolean;
  oidc: boolean;
  /** Codefox Auth: a link, not an Auth.js provider. */
  codefox: boolean;
}

interface Props {
  providers: Providers;
  operator?: string | null;
  sso: SsoIdentity;
  inviteOnly?: boolean;
  oidcProviderId?: "oidc" | "auth0";
  /** Goes to single sign-on as soon as the page loads (`AUTH_OIDC_AUTO_START=on`, decided by the page). */
  autoStart?: boolean;
}

/**
 * Nothing when this install has nothing true to say. The library puts this inside one `<p>`, so the two
 * sentences are spans.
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
          {/*
           * Underlined at rest: the accent against the text around it is only 1.03:1, so the line is what marks this as
           * a link (WCAG 1.4.1). Long addresses break, because a browser never breaks after a dot.
           */}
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
 * Google and OIDC are Auth.js providers whose sign-in is a CSRF-bearing `signIn()` call, so they are buttons
 * rather than the library's link doors. `pending` is the Suspense fallback: the same card, disabled.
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
  // An unknown code is not printed: raw identifiers stay off this screen. Support has it in the address bar and
  // the server log.

  const [inlineError, setInlineError] = useState<string | null>(null);

  const handleSignIn = async (provider: "google" | "oidc" | "auth0") => {
    setBusy(provider);
    setInlineError(null);
    try {
      // signIn can resolve with { error } without navigating.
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

  // Once, and never beside an error: a refusal is drawn, not retried into a loop.
  const started = useRef(false);
  useEffect(() => {
    if (!autoStart || pending || errorParam || started.current) return;
    started.current = true;
    void handleSignIn(oidcProviderId);
    // handleSignIn is recreated each render; the ref makes this run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, pending, errorParam, oidcProviderId]);

  // An install on its own OIDC provider has no Google account to name. "Ask an admin" is left out when
  // `SUPPORT_EMAIL` is set, because the footer says it.
  const who = signInPrompt(providers, operator);
  const ask = inviteOnly ? "Ask a manager to invite the address you sign in with." : "Ask a manager if you need access.";
  const prompt = sso.supportEmail ? who : `${who} ${ask}`;
  const disabled = pending || busy !== null;

  return (
    <SignInScreen
      // The byline, never the anchor wordmark. Keep it the same block as PasswordScreens.tsx.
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
          // Primary alone, secondary under another button.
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
          // Primary alone, secondary under another button.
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
          // Primary alone, secondary under another button.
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
