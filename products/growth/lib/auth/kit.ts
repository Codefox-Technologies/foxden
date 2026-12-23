// The auth kit bound to Growth. It imports next/headers and next/navigation, so code that does not run inside Next
// (the worker, a script) imports the session module instead.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { rateLimit, rateLimitRefund } from "@codefox/shared/http/rate-limit.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { needsSetup } from "./bootstrap";
import { codefoxAuthClient, firstBoot } from "./codefox";
import { clientIp, isSameOrigin } from "./request-guard";
import { sessionStore, type User } from "./session";

export const HOME = "/";

/**
 * Growth's half of `@codefox/shared/auth/product-auth`. Every port is an arrow, read at call time, so a test may
 * stand in for any.
 */
export const auth = createProductAuth<User>({
  cookiePrefix: "growth",
  baseUrl: () => env().BASE_URL,
  defaultLanding: HOME,
  db: () => getDb(),
  sessions: sessionStore,
  users: { table: users, email: users.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin: (req) => isSameOrigin(req),
  clientIp: (req) => clientIp(req),
  // Caps online guessing per address; each attempt also costs argon2's memory, so it is a guard on that too.
  rateLimit: (ip) => rateLimit("login", ip, { max: 10, windowMs: 10 * 60_000 }),
  // A correct sign-in gives its try back: the limit is for guesses, and a whole office signs in from one address.
  rateLimitRefund: (ip) => rateLimitRefund("login", ip),
  // No switch-off here; an agent has no password and never signs in, and reads as a wrong password.
  mayUsePassword: (user) => user.kind === "person",
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  // Admin re-emits a grant when a first sign-in links its account: folded here, so `enforce` admits them at once.
  refreshAccess: () => refreshAccessNow(),
  // With Admin connected the first sign-in, whoever's it is, sets the install up: there is no /setup to stop at.
  needsSetup: async () => setupComesFirst(firstBoot()) && (await needsSetup(getDb())),
});
