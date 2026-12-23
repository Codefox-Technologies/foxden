// The auth kit bound to Library. It imports next/headers and next/navigation, which must not reach
// plain Node imports (tests, the collab service): those import the session module instead.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { rateLimit, rateLimitRefund } from "@codefox/shared/http/rate-limit.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { syncPeopleFromAdmin } from "@/lib/people/from-admin";
import { codefoxAuthClient, firstBoot } from "@/lib/auth/codefox";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { LOGIN_EMAIL_COOKIE, LOGIN_EMAIL_MAX_AGE_S } from "./login-words";
import { ensurePersonalSpace, needsSetup } from "./provision";
import { sessionStore, type User } from "./session";

/** Every port is an arrow, read at call time, so a test may mock any. */
export const auth = createProductAuth<User>({
  cookiePrefix: "library",
  baseUrl: () => env().BASE_URL,
  defaultLanding: "/",
  db: () => getDb(),
  sessions: sessionStore,
  users: { table: users, email: users.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin: (req) => isSameOrigin(req),
  clientIp: (req) => clientIp(req),
  // Caps online guessing per address; each attempt also costs argon2's memory, so it is a DoS guard too.
  rateLimit: (ip) => rateLimit("login", ip, { max: 10, windowMs: 10 * 60_000 }),
  // A correct sign-in gives its try back: the limit is for guesses, and a whole office signs in from one address.
  rateLimitRefund: (ip) => rateLimitRefund("login", ip),
  // A switched-off account and an agent (which never signs in) read as a wrong password.
  mayUsePassword: (user) => !user.deactivatedAt && user.kind === "person",
  // Every door ends with the person's personal space (made on their first sign-in).
  beforeSession: async (user) => {
    await ensurePersonalSpace(getDb(), user);
  },
  // The form keeps what was typed: a refused address waits a few minutes for /login, never in a URL.
  rememberTypedEmail: async (email) => {
    const jar = await cookies();
    if (email === null) jar.set(LOGIN_EMAIL_COOKIE, "", { path: "/login", maxAge: 0 });
    else
      jar.set(LOGIN_EMAIL_COOKIE, email.toLowerCase(), {
        path: "/login",
        maxAge: LOGIN_EMAIL_MAX_AGE_S,
        httpOnly: true,
        sameSite: "lax",
        secure: env().BASE_URL.startsWith("https"),
      });
  },
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  refreshAccess: () => refreshAccessNow(),
  syncPeople: () => syncPeopleFromAdmin(getDb()),
  // With Admin connected the first sign-in, whoever's it is, sets the install up: there is no /setup to stop at.
  needsSetup: async () => setupComesFirst(firstBoot()) && (await needsSetup(getDb())),
});
