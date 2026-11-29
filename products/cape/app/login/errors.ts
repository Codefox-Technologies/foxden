import { signInError as suiteSignInError } from "@/packages/brand/react/messages/signIn";

/** The sign-in screen's words for `?error=`: the suite's table (`packages/brand/react/messages/signIn`). */
export function signInError(code: string | undefined): string | null {
  return suiteSignInError(code, "Cape Calls");
}

/** First boot's words (`app/setup/page.tsx`, `POST /api/auth/setup`). */
export const SETUP_ERRORS: Record<string, string> = {
  missing_details: "Fill in your name, email and password.",
  weak_password: "Choose a password of at least 12 characters.",
  rate_limited: "Too many attempts from here. Wait ten minutes, then try again.",
};

export function setupError(code: string | undefined): string | null {
  return code ? (SETUP_ERRORS[code] ?? "Setup failed. Check your details and try again.") : null;
}
