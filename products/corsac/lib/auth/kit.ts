// Kept out of the lib/auth barrel: it imports next/headers and next/navigation, which must not leak into
// non-Next test imports.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createProductAuth } from "@codefox/shared/auth/product-auth.ts";
import { setupComesFirst } from "@codefox/shared/auth/first-owner.ts";
import { decideAccess, refreshAccessNow } from "@/lib/access/feed";
import { syncPeopleFromAdmin } from "@/lib/access/people-from-admin";
import { needsSetup } from "@/lib/auth";
import type { User } from "@/lib/auth/bootstrap";
import { codefoxAuthClient, firstBoot } from "@/lib/auth/codefox";
import { clientIp, isSameOrigin } from "@/lib/auth/request-guard";
import { sessionStore } from "@/lib/auth/session";
import { codefoxAuthConfig, env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { playgroundOn } from "@/lib/playground";

export const auth = createProductAuth<User>({
  cookiePrefix: "corsac",
  baseUrl: () => env().BASE_URL,
  defaultLanding: "/documents",
  db: () => db,
  sessions: sessionStore,
  users: { table: users, email: users.email },
  cookies: () => cookies(),
  headers: () => headers(),
  redirect: (url) => redirect(url),
  isSameOrigin: (req) => isSameOrigin(req),
  clientIp: (req) => clientIp(req),
  // Each attempt also allocates argon2's 19 MiB, so the per-IP cap doubles as DoS protection.
  rateLimit: (ip) => rateLimit("login", ip, { max: 10, windowMs: 10 * 60_000 }),
  // A deactivated account and an agent read as a wrong password; so does everybody on the playground, which has
  // no password door.
  mayUsePassword: (user) => !user.deactivatedAt && user.kind !== "agent" && !playgroundOn(),
  // Arrows, not references: each is read at call time (and a test may mock any of them).
  codefoxConfig: () => codefoxAuthConfig(),
  codefoxClient: () => codefoxAuthClient(),
  decideAccess: (userId) => decideAccess(userId),
  refreshAccess: () => refreshAccessNow(),
  syncPeople: () => syncPeopleFromAdmin(db),
  // With Admin connected the first sign-in sets the install up: there is no /setup to stop at.
  needsSetup: async () => setupComesFirst(firstBoot()) && (await needsSetup(db)),
});
