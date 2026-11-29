import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `requireUser`'s signed-out redirect carries the path `proxy.ts` saw as
 * `?next=`, so a deep link into Fennec survives sign-in — and drops anything
 * that is not a same-origin relative path.
 */

const state = vi.hoisted(() => ({ requestPath: null as string | null, user: null as null | { id: string; role: string } }));

class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (state.user ? { value: "session-token" } : undefined) }),
  headers: async () => ({
    get: (name: string) => (name === "x-codefox-request-path" ? state.requestPath : null),
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
}));
vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ NODE_ENV: "test" }) }));
vi.mock("@/modules/auth/service", () => ({ logout: async () => {}, validateSession: async () => state.user }));
vi.mock("@/modules/access/feed", () => ({ decideAccess: async () => ({ allow: true, wouldDeny: false }) }));

import { requireAdmin, requireUser } from "./session";

async function redirectedTo(): Promise<string> {
  try {
    await requireUser();
  } catch (e) {
    if (e instanceof RedirectError) return e.to;
    throw e;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.requestPath = null;
  state.user = null;
});

// Meridian: a member sent home from People read nothing about why.
describe("requireAdmin, a member", () => {
  it("sends them to the Overview with the reason it shows", async () => {
    state.user = { id: "usr_member", role: "member" };
    await expect(requireAdmin()).rejects.toThrow("redirect:/?denied=admin");
    state.user = { id: "usr_admin", role: "admin" };
    await expect(requireAdmin()).resolves.toMatchObject({ id: "usr_admin" });
  });
});

describe("requireUser, signed out", () => {
  it("redirects to /login with no requested path", async () => {
    expect(await redirectedTo()).toBe("/login");
  });

  it("carries the requested path as next", async () => {
    state.requestPath = "/deals/dl_1?tab=notes";
    expect(await redirectedTo()).toBe("/login?next=%2Fdeals%2Fdl_1%3Ftab%3Dnotes");
  });

  it("drops a requested path that is not a same-origin relative path", async () => {
    for (const hostile of ["//evil.example", "https://evil.example", "/\\evil.example", "/\t/evil.example"]) {
      state.requestPath = hostile;
      expect(await redirectedTo(), hostile).toBe("/login");
    }
  });
});
