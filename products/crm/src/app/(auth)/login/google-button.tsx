import { getTranslations } from "next-intl/server";
import { ProductMark } from "@brand/react/Lockup";

/** Google's brand mark, inlined so the button works with no network. */
function GoogleMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 18 18" aria-hidden focusable="false">
      <path
        fill="#4285F4"
        d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"
      />
      <path
        fill="#34A853"
        d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.81.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z"
      />
      <path
        fill="#FBBC05"
        d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z"
      />
      <path
        fill="#EA4335"
        d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z"
      />
    </svg>
  );
}

/** A start route, carrying where the person was headed (already validated). */
const startHref = (provider: "codefox" | "entra" | "google", next?: string | null) =>
  next ? `/api/auth/${provider}/start?next=${encodeURIComponent(next)}` : `/api/auth/${provider}/start`;

// The edge is the line round a field, which the sign-in page lifts to 3:1
// (`auth-screen`, globals.css); `border-border` was 1.2:1 in either theme.
const buttonClass =
  "flex w-full items-center justify-center gap-3 rounded-lg border border-[var(--fx-line-strong)] bg-card px-4 py-3 text-sm font-semibold text-foreground shadow-xs fx-press hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

/**
 * Central sign-in through Codefox Admin — the same plain-link shape as the
 * Google button below; the redirect goes to admin's `/api/authorize` instead.
 * It names the company running this instance (`signInName`), so a customer's
 * own install never says "Continue with Codefox".
 */
export async function CodefoxSignInButton({ next, name }: { next?: string | null; name: string }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("codefox", next)} className={buttonClass}>
      <ProductMark app="fennec" size={18} />
      {t("continueWithCodefox", { name })}
    </a>
  );
}

/** Microsoft's four-square mark, inlined so the button works with no network. */
function MicrosoftMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 18 18" aria-hidden focusable="false">
      <path fill="#F25022" d="M0 0h8.55v8.55H0z" />
      <path fill="#7FBA00" d="M9.45 0H18v8.55H9.45z" />
      <path fill="#00A4EF" d="M0 9.45h8.55V18H0z" />
      <path fill="#FFB900" d="M9.45 9.45H18V18H9.45z" />
    </svg>
  );
}

/**
 * Microsoft Entra ID sign-in. Same plain-link shape as the other two; the
 * redirect goes to Microsoft's `organizations` authority and comes back at
 * `/api/auth/entra/callback`.
 */
export async function MicrosoftSignInButton({ next }: { next?: string | null }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("entra", next)} className={buttonClass}>
      <MicrosoftMark className="size-[18px]" />
      {t("continueWithMicrosoft")}
    </a>
  );
}

/**
 * Sign-in is a plain link, not a form: the whole flow is a redirect to Google
 * and back, so there is nothing to submit and no client state to hold.
 */
export async function GoogleSignInButton({ next }: { next?: string | null }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("google", next)} className={buttonClass}>
      <GoogleMark className="size-[18px]" />
      {t("continueWithGoogle")}
    </a>
  );
}
