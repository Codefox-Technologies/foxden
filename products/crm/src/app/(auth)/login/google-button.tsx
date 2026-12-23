import { getTranslations } from "next-intl/server";
import { GoogleMark } from "@brand/react/icons";
import { ProductMark } from "@brand/react/Lockup";

const startHref = (provider: "codefox" | "entra" | "google", next?: string | null) =>
  next ? `/api/auth/${provider}/start?next=${encodeURIComponent(next)}` : `/api/auth/${provider}/start`;

// The edge is the line round a field, which `auth-screen` (globals.css) lifts to 3:1; `border-border` is
// 1.2:1.
const buttonClass =
  "flex w-full items-center justify-center gap-3 rounded-lg border border-[var(--fx-line-strong)] bg-card px-4 py-3 text-sm font-semibold text-foreground shadow-xs fx-press hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";

export async function CodefoxSignInButton({ next, name }: { next?: string | null; name: string }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("codefox", next)} className={buttonClass}>
      <ProductMark app="fennec" size={18} />
      {t("continueWithCodefox", { name })}
    </a>
  );
}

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

export async function MicrosoftSignInButton({ next }: { next?: string | null }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("entra", next)} className={buttonClass}>
      <MicrosoftMark className="size-[18px]" />
      {t("continueWithMicrosoft")}
    </a>
  );
}

export async function GoogleSignInButton({ next }: { next?: string | null }) {
  const t = await getTranslations("auth");
  return (
    <a href={startHref("google", next)} className={buttonClass}>
      <GoogleMark size={18} />
      {t("continueWithGoogle")}
    </a>
  );
}
