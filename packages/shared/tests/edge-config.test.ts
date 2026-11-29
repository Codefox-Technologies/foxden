/**
 * The dormant escape hatch, and the one deployment shape it must not open.
 *
 * `createEdgeAuthConfig` authorizes everything while SSO is unconfigured, on
 * the assumption that a self-host installer has put Basic-Auth in front. That
 * assumption does not hold for Codefox's own box, which has no htpasswd — so
 * the hatch is closed for anything wired to the console.
 */

import { describe, expect, it } from "vitest";
import type { NextAuthConfig } from "next-auth";
import { createEdgeAuthConfig } from "../src/auth/edge-config.ts";

/** Call `authorized` the way Auth.js does, with no session. */
function authorized(config: NextAuthConfig, pathname: string): boolean {
  const request = { nextUrl: { pathname } } as Parameters<
    NonNullable<NonNullable<NextAuthConfig["callbacks"]>["authorized"]>
  >[0]["request"];
  return Boolean(config.callbacks?.authorized?.({ auth: null, request }));
}

/** `ProcessEnv` requires NODE_ENV, so build every case off a base that has it. */
const env = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  ...over,
});

const SSO = { AUTH_GOOGLE_ID: "client-id.apps.googleusercontent.com" };
const CONSOLE = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com" };

describe("dormant mode", () => {
  it("authorizes everything for a self-host install (no SSO, no console)", () => {
    const config = createEdgeAuthConfig({ env: env() });
    expect(authorized(config, "/")).toBe(true);
    expect(authorized(config, "/api/meetings")).toBe(true);
  });

  it("fails closed when a console-wired deployment has lost its SSO config", () => {
    const config = createEdgeAuthConfig({ env: env(CONSOLE) });
    expect(authorized(config, "/")).toBe(false);
    expect(authorized(config, "/api/meetings")).toBe(false);
  });

  it("still requires a session once SSO is on, console or not", () => {
    for (const vars of [SSO, { ...SSO, ...CONSOLE }]) {
      const config = createEdgeAuthConfig({ env: env(vars) });
      expect(authorized(config, "/")).toBe(false);
      // HMAC-authenticated webhooks carry no session and stay reachable.
      expect(authorized(config, "/api/webhooks/recall")).toBe(true);
    }
  });

  it("honours an explicit ssoEnabled over the console discriminator", () => {
    const config = createEdgeAuthConfig({ env: env(CONSOLE), ssoEnabled: true });
    expect(authorized(config, "/")).toBe(false);
  });
});
