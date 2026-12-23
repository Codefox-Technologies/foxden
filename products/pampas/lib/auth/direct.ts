import { cookies } from "next/headers";
import { createDirectDoors } from "@codefox/shared/auth/direct-doors.ts";
import { reportIdentityLink } from "@/lib/access/link";
import { signInDoors } from "@/lib/auth/codefox";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { allowedEmailDomains, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { db } from "@/lib/db/client";

/** Pampas' half of `@codefox/shared/auth/direct-doors`: Google and Microsoft sign-in where no Admin is connected. */
export const directDoors = createDirectDoors({
  baseUrl: () => env().BASE_URL,
  cookies: () => cookies(),
  cookieNames: { google: "pampas_oauth", entra: "pampas_entra_oauth" },
  doors: signInDoors,
  google: () => googleOidcConfig(),
  entra: () => entraConfig(),
  allowedDomains: () => allowedEmailDomains(),
  provision: (identity) => findOrCreateSsoUser(db, identity),
  startSession: auth.startSession,
  report: reportIdentityLink,
  landing: "/forms",
});
