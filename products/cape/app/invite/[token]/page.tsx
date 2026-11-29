import type { Metadata } from "next";
import SignInBrand from "@/app/components/SignInBrand";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";

export const metadata: Metadata = { title: "Accept invitation", robots: { index: false } };

const ERRORS: Record<string, string> = {
  invalid: "This invitation link is not valid any more. Ask a manager for a new one.",
  details: "Enter your name.",
  password: "Choose a password of at least 12 characters.",
  rate_limited: "Too many attempts from here. Wait ten minutes, then try again.",
};

/** The one-time link an admin copied from the Users page (M1 sends no email). */
export default async function InvitePage({ params, searchParams }: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { token } = await params;
  const { error } = await searchParams;
  const message = typeof error === "string" ? ERRORS[error] ?? ERRORS.invalid : null;
  return (
    <SignInScreen brand={<SignInBrand />} title="Set up your account" intro="You have been invited to Cape Calls. Choose your name and a password." error={message}>
        {/* The sign-in screen's own form grammar (SignInScreen.tsx): a label holding its field, then the full-width submit. */}
        <form method="post" action="/api/auth/invite">
          <input type="hidden" name="token" value={token} />
          <label className="fx-label fx-screen-field">Name<input className="fx-input fx-input-touch" name="name" autoComplete="name" required maxLength={120} /></label>
          <label className="fx-label fx-screen-field">Password<input className="fx-input fx-input-touch" name="password" type="password" autoComplete="new-password" minLength={12} required /></label>
          <button className="fx-btn fx-btn-touch fx-btn-primary fx-screen-submit" type="submit">Set up account</button>
        </form>
    </SignInScreen>
  );
}
