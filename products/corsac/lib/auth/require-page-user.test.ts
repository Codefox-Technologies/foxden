import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Redirect behavior of the per-page session guard, with a mocked cookie
 * store: pages must not rely on the (dashboard) layout for auth, so this
 * helper is the boundary and its branches are pinned here.
 */

const state = vi.hoisted(() => ({
  cookieValue: undefined as string | undefined,
  sessionUser: null as { id: string; role: string } | null,
  setupNeeded: false,
  requestPath: null as string | null,
}));

// `redirect` throws in Next.js; mirror that so the guard never falls through.
class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`redirect:${to}`);
  }
}

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "corsac_session" && state.cookieValue !== undefined
        ? { name, value: state.cookieValue }
        : undefined,
  }),
  headers: async () => ({
    get: (name: string) => (name === "x-codefox-request-path" ? state.requestPath : null),
  }),
}));
// `forbidden` throws too (Next's 403 interrupt); a marker the tests can tell apart.
class ForbiddenError extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new RedirectError(to);
  },
  forbidden: () => {
    throw new ForbiddenError("forbidden");
  },
}));
vi.mock("@/lib/db/client", () => ({ db: {} }));
vi.mock("@/lib/config/env", () => ({ env: () => ({ BASE_URL: "http://localhost" }) }));
vi.mock("@/lib/auth/session", () => ({
  sessionStore: { getSessionUser: async () => state.sessionUser },
}));
vi.mock("@/lib/auth", () => ({
  needsSetup: async () => state.setupNeeded,
}));

import { requireActionUser, requireAdminActionUser, requireAdminPageUser, requirePageUser } from "./require-page-user";

async function redirectedTo(guard: () => Promise<unknown> = requirePageUser): Promise<string> {
  try {
    await guard();
  } catch (e) {
    if (e instanceof RedirectError) return e.to;
    throw e;
  }
  throw new Error("expected a redirect");
}

beforeEach(() => {
  state.cookieValue = undefined;
  state.sessionUser = null;
  state.setupNeeded = false;
  state.requestPath = null;
});

describe("requirePageUser", () => {
  it("redirects to /login when no session cookie is present", async () => {
    expect(await redirectedTo()).toBe("/login");
  });

  it("redirects to /login when the cookie maps to no live session", async () => {
    state.cookieValue = "stale-token";
    expect(await redirectedTo()).toBe("/login");
  });

  it("carries the requested path to /login as next, so a deep link survives sign-in", async () => {
    state.requestPath = "/documents/doc_1?tab=audit";
    expect(await redirectedTo()).toBe("/login?next=%2Fdocuments%2Fdoc_1%3Ftab%3Daudit");
  });

  it("drops a requested path that is not a same-origin relative path", async () => {
    for (const hostile of ["//evil.example", "https://evil.example", "/\\evil.example", "/\t/evil.example"]) {
      state.requestPath = hostile;
      expect(await redirectedTo(), hostile).toBe("/login");
    }
  });

  it("redirects to /setup instead while no users exist (first boot)", async () => {
    state.setupNeeded = true;
    expect(await redirectedTo()).toBe("/setup");
  });

  it("returns the user when the cookie maps to a live session", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    await expect(requirePageUser()).resolves.toEqual({ id: "usr_1", role: "admin" });
  });
});

/**
 * The access feed is consulted here and **acted on nowhere**. Both cases below
 * are the pinned proof of that: with no console configured the guard behaves
 * exactly as it did before the feed existed, and even a feed that says "deny"
 * only produces a log line.
 */
describe("the access-feed hook", () => {
  it("returns the user and warns nothing when no console is configured", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    // The real feed module, over the env mock above: it supplies no
    // CODEFOX_AUTH_* pair, so `decideAccess` short-circuits before any of it.
    await expect(requirePageUser()).resolves.toEqual({ id: "usr_1", role: "admin" });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("shadow mode: returns the user when the feed would deny, logging the id and not the address", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    vi.resetModules();
    // Shadow: the decision allows but flags wouldDeny — the guard logs and lets through.
    vi.doMock("@/lib/access/feed", () => ({
      decideAccess: async () => ({ allow: true, wouldDeny: true, reason: "grant_revoked" }),
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const { requirePageUser: guardOverDenial } = await import("./require-page-user");
      await expect(guardOverDenial()).resolves.toEqual({ id: "usr_1", role: "admin" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("usr_1");
    } finally {
      warn.mockRestore();
      vi.doUnmock("@/lib/access/feed");
      vi.resetModules();
    }
  });

  it("enforce mode: redirects to /login?error=refused when the decision denies", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    vi.resetModules();
    vi.doMock("@/lib/access/feed", () => ({
      decideAccess: async () => ({ allow: false, wouldDeny: true, reason: "grant_revoked" }),
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const { requirePageUser: guardOverDenial } = await import("./require-page-user");
      await expect(guardOverDenial()).rejects.toThrow("redirect:/login?error=refused");
      expect(String(warn.mock.calls[0][0])).toContain("usr_1");
    } finally {
      warn.mockRestore();
      vi.doUnmock("@/lib/access/feed");
      vi.resetModules();
    }
  });
});

describe("requireAdminPageUser", () => {
  it("redirects a signed-out visitor to /login, like the session guard", async () => {
    expect(await redirectedTo(requireAdminPageUser)).toBe("/login");
  });

  it("refuses a member with forbidden(), so the page says it is for managers instead of redirecting", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_2", role: "member" };
    await expect(requireAdminPageUser()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("returns the user when they are a manager", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    await expect(requireAdminPageUser()).resolves.toEqual({ id: "usr_1", role: "admin" });
  });
});

/** The settings actions' guard keeps the old answer: a member is sent to /documents and nothing runs. */
describe("requireAdminActionUser", () => {
  it("redirects a signed-out visitor to /login", async () => {
    expect(await redirectedTo(requireAdminActionUser)).toBe("/login");
  });

  it("redirects a member to /documents", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_2", role: "member" };
    expect(await redirectedTo(requireAdminActionUser)).toBe("/documents");
  });

  it("returns the user when they are a manager", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "admin" };
    await expect(requireAdminActionUser()).resolves.toEqual({ id: "usr_1", role: "admin" });
  });
});

/** A server action is an endpoint: it runs Admin's access decision like a page, not only the local session. */
describe("requireActionUser", () => {
  it("redirects a signed-out caller to /login", async () => {
    expect(await redirectedTo(requireActionUser)).toBe("/login");
  });

  it("returns the user when the cookie maps to a live session", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "member" };
    await expect(requireActionUser()).resolves.toEqual({ id: "usr_1", role: "member" });
  });

  it("enforce mode: refuses a person Admin revoked, though their session is still live", async () => {
    state.cookieValue = "live-token";
    state.sessionUser = { id: "usr_1", role: "member" };
    vi.resetModules();
    vi.doMock("@/lib/access/feed", () => ({
      decideAccess: async () => ({ allow: false, wouldDeny: true, reason: "grant_revoked" }),
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const { requireActionUser: guardOverDenial } = await import("./require-page-user");
      await expect(guardOverDenial()).rejects.toThrow("redirect:/login?error=refused");
    } finally {
      warn.mockRestore();
      vi.doUnmock("@/lib/access/feed");
      vi.resetModules();
    }
  });
});
