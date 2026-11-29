// The auth kit bound to Cape. It imports next/headers and next/navigation, so
// callers that do not run inside Next import the session module instead.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { actingUser } from "@/lib/auth/actor";
import { needsSetup, type User } from "@/lib/auth/bootstrap";
import { codefoxAuthClient } from "@/lib/auth/codefox";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { sessionStore } from "@/lib/auth/session";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

/**
 * Cape's half of `@codefox/shared/auth/product-auth`: its names, tables and
 * rules. Every port is an arrow, read at call time (and a test may mock any).
 */
export const auth = createProductAuth<User>({
  cookiePrefix: "cape",
  baseUrl: () => env().BASE_URL,
  // The operator surface lives on the console origin when one is configured.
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
  // A deactivated account keeps its password hash; it just cannot sign in (0014). An agent (0089) never signs in at all.
  mayUsePassword: (user) => !user.deactivatedAt && user.kind !== "agent",
  // CC-25: inside an MCP tool call, the key's owner (`lib/auth/actor.ts`), never a cookie the MCP request may carry.
  actingUser: () => actingUser(),
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  // Admin re-emits a new person's grant against their Cape id when the link lands; fold it before the redirect,
  // or `enforce` refuses their first requests `no_grant` until the next poll.
  refreshAccess: () => refreshAccessNow(),
  needsSetup: () => needsSetup(db),
});
