// The auth kit bound to Cape. It imports next/headers and next/navigation, so
// callers that do not run inside Next import the session module instead.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { syncPeopleFromAdmin } from "@/lib/admin/people-from-admin";
import { actingUser } from "@/lib/auth/actor";
import { needsSetup, type User } from "@/lib/auth/bootstrap";
import { codefoxAuthClient, firstBoot } from "@/lib/auth/codefox";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { sessionStore } from "@/lib/auth/session";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

/** Every port is an arrow, read at call time, so a test may mock any. */
export const auth = createProductAuth<User>({
  cookiePrefix: "cape",
  baseUrl: () => env().BASE_URL,
  landingOrigin: () => env().CAPE_CONSOLE_ORIGIN ?? env().BASE_URL,
  defaultLanding: "/console",
  db: () => db,
  sessions: sessionStore,
  users: { table: users, email: users.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin: (req) => isSameOrigin(req),
  clientIp: (req) => clientIp(req),
  rateLimit: (ip) => rateLimit("login", ip, { max: 10, windowMs: 600_000 }),
  // A deactivated account keeps its password hash and cannot sign in. An agent never signs in at all.
  mayUsePassword: (user) => !user.deactivatedAt && user.kind !== "agent",
  // Inside an MCP tool call, the key's owner (`lib/auth/actor.ts`), never a cookie the MCP request may carry.
  actingUser: () => actingUser(),
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  // Admin re-emits a new person's grant against their Cape id when the link lands; fold it before the redirect, or
  // `enforce` refuses their first requests `no_grant` until the next poll.
  refreshAccess: () => refreshAccessNow(),
  syncPeople: () => syncPeopleFromAdmin(),
  // With Admin connected the first sign-in, whoever's it is, sets the install up: there is no /setup to stop at.
  needsSetup: async () => setupComesFirst(firstBoot()) && (await needsSetup(db)),
});
