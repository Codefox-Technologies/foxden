import { cookies } from "next/headers";
import { createDirectDoors } from "@codefox/shared/auth/direct-doors.ts";
import { signInDoors } from "@/lib/auth/codefox";
import { signIn } from "@/lib/auth/cookies";
import { findOrCreateSsoUser } from "@/lib/auth/provision";
import { allowedEmailDomains, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";

/** Library's half of `@codefox/shared/auth/direct-doors`: Google and Microsoft sign-in where no Admin is connected. */
export const directDoors = createDirectDoors({
  baseUrl: () => env().BASE_URL,
  cookies: () => cookies(),
  cookieNames: { google: "library_google_oauth", entra: "library_entra_oauth", returnTo: "library_sso_return" },
  doors: signInDoors,
  google: () => googleOidcConfig(),
  entra: () => entraConfig(),
  allowedDomains: () => allowedEmailDomains(),
  // `findOrCreateSsoUser` lets in a new person only where an organisation holds their address's domain.
  entraByDomain: false,
  provision: (identity) => findOrCreateSsoUser(getDb(), identity),
  closed: (user) => (user.deactivatedAt ? "account_disabled" : null),
  startSession: signIn,
  landing: "/",
});
