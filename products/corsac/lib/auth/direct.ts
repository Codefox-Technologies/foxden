import { cookies } from "next/headers";
import { createDirectDoors } from "@codefox/shared/auth/direct-doors.ts";
import { relayAuthorizeUrl } from "@codefox/shared/integrations/relay.ts";
import { reportIdentityLink } from "@/lib/access/link";
import { signInDoors } from "@/lib/auth/codefox";
import { auth } from "@/lib/auth/kit";
import { findOrCreateSsoUser } from "@/lib/auth/sso";
import { allowedEmailDomains, entraConfig, env, googleOidcConfig } from "@/lib/config/env";
import { db } from "@/lib/db/client";

export const directDoors = createDirectDoors({
  baseUrl: () => env().BASE_URL,
  cookies: () => cookies(),
  cookieNames: { google: "corsac_oauth", entra: "corsac_entra_oauth" },
  doors: signInDoors,
  google: () => googleOidcConfig(),
  entra: () => entraConfig(),
  allowedDomains: () => allowedEmailDomains(),
  provision: (identity) => findOrCreateSsoUser(db, identity),
  // A deactivated account reads as every other refusal does.
  closed: (user) => (user.deactivatedAt ? "refused" : null),
  startSession: auth.startSession,
  report: reportIdentityLink,
  landing: "/documents",
  googleUrl: (url) => relayAuthorizeUrl(env(), "corsac.google", url),
});
