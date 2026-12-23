// The auth kit bound to Pampas. It imports next/headers and next/navigation, so
// callers that do not run inside Next import the session module instead.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { needsSetup, type User } from "@/lib/auth/bootstrap";
import { codefoxAuthClient, firstBoot } from "@/lib/auth/codefox";
import { stampReauth } from "@/lib/auth/reauth";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { sessionStore } from "@/lib/auth/session";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { rateLimit } from "@codefox/shared/http/rate-limit";

export const auth = createProductAuth<User>({
  cookiePrefix: "pampas",
  baseUrl: () => env().BASE_URL,
  defaultLanding: "/forms",
  db: () => db,
  sessions: sessionStore,
  users: { table: users, email: users.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin: (req) => isSameOrigin(req),
  clientIp: (req) => clientIp(req),
  rateLimit: (ip) => rateLimit("login", ip, { max: 10, windowMs: 600_000 }),
  // No deactivation switch, so anyone with a password may use it, except an agent: it has none, and never signs in.
  mayUsePassword: (user) => user.kind !== "agent",
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  refreshAccess: () => refreshAccessNow(),
  // With Admin connected the first sign-in, whoever's it is, sets the install up: there is no /setup to stop at.
  needsSetup: async () => setupComesFirst(firstBoot()) && (await needsSetup(db)),
  // A step-up through Codefox Admin, proven by the kit (a fresh sign-in, the same person), stamps this session.
  onStepUp: (sessionId) => stampReauth(sessionId),
});
