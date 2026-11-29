/**
 * Edge-safe half of the shared Auth.js config (providers + `authorized`), with NO
 * database imports so `middleware.ts` can load it. DB callbacks live in `./next-auth.ts`.
 */

import Google from "next-auth/providers/google";
import type { NextAuthConfig } from "next-auth";

export interface EdgeAuthOptions {
  /** Paths authenticated by something other than a session (webhooks, health). */
  publicPathPrefixes?: string[];
  signInPage?: string;
  /** When false, all requests pass unless console-wired (see `authorized`). Defaults to `Boolean(env.AUTH_GOOGLE_ID)`. */
  ssoEnabled?: boolean;
  /** Used ONLY while SSO is off: @auth/core asserts a secret even for dormant middleware. */
  dormantSecret?: string;
  env?: NodeJS.ProcessEnv;
}

export function createEdgeAuthConfig(options: EdgeAuthOptions = {}): NextAuthConfig {
  const env = options.env ?? process.env;
  const ssoEnabled = options.ssoEnabled ?? Boolean(env.AUTH_GOOGLE_ID);
  const publicPrefixes = options.publicPathPrefixes ?? ["/api/webhooks"];

  return {
    providers: [Google],
    pages: { signIn: options.signInPage ?? "/signin" },
    trustHost: true,
    secret: env.AUTH_SECRET ?? (ssoEnabled ? undefined : options.dormantSecret),
    callbacks: {
      authorized({ auth, request }) {
        // Dormant mode relies on a self-host installer's Basic-Auth. Fleet deployments set
        // CODEFOX_AUTH_ORIGIN and have no such gate, so SSO-less there fails closed.
        if (!ssoEnabled) return !env.CODEFOX_AUTH_ORIGIN;
        const { pathname } = request.nextUrl;
        if (publicPrefixes.some((p) => pathname.startsWith(p))) return true;
        return Boolean(auth);
      },
    },
  } satisfies NextAuthConfig;
}
