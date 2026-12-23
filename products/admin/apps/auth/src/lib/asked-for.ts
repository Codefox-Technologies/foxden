import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";

/**
 * Where the console's guard sends somebody it does not let in. Signed out: the sign-in page, which brings them back
 * to the page they asked for. Signed in with no level in Admin: that page's refusal, which names who can help, or
 * their own profile, where their apps are, when no page in particular was asked for (the bare address).
 */
export function consoleTurnsAway(askedFor: string | null, signedIn: boolean): string {
  const page = safeReturnPath(askedFor);
  const next = page && page !== "/" ? `next=${encodeURIComponent(page)}` : null;
  if (signedIn) return next ? `/signin?refused=no_console_access&${next}` : "/profile";
  return next ? `/signin?${next}` : "/signin";
}
