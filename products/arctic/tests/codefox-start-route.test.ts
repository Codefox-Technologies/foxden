import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The Codefox leg's start at its HTTP boundary. Only a navigation starts a sign-in: the live test
 * found the page's polling and the client router's RSC fetches running this route behind the visitor's back, each
 * minting a state cookie over the one the visitor's real sign-in carried, which then failed at the callback.
 */
vi.mock("server-only", () => ({}));

const { GET } = await import("@/app/api/auth/codefox/start/route");
const saved = { ...process.env };

beforeEach(() => {
  process.env.APP_URL = "https://meet.example.test";
  process.env.CODEFOX_AUTH_ISSUER = "https://admin.example.test";
});

afterEach(() => {
  process.env = { ...saved };
});

const start = (query: string, mode?: string) =>
  GET(new NextRequest(`https://meet.example.test/api/auth/codefox/start${query}`, mode ? { headers: { "sec-fetch-mode": mode } } : {}));

describe("GET /api/auth/codefox/start", () => {
  it("refuses a fetch with a 401 and sets no state cookie", async () => {
    for (const mode of ["cors", "same-origin", "no-cors"]) {
      const res = await start("", mode);
      expect(res.status, mode).toBe(401);
      expect(res.headers.getSetCookie(), mode).toEqual([]);
    }
  });

  it("starts a navigation, keeping a deep link Auth.js wrote as an absolute URL on this origin", async () => {
    const callbackUrl = encodeURIComponent("https://meet.example.test/settings/notifications?tab=email");
    const res = await start(`?callbackUrl=${callbackUrl}`, "navigate");
    expect(new URL(res.headers.get("location")!).origin).toBe("https://admin.example.test");
    const set = res.headers.getSetCookie();
    expect(set.some((c) => c.startsWith("arctic_codefox_oauth="))).toBe(true);
    expect(set.find((c) => c.startsWith("arctic_codefox_return="))).toContain(encodeURIComponent("/settings/notifications?tab=email"));
  });

  it("treats a browser that sends no Fetch Metadata as navigating", async () => {
    const res = await start("");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("arctic_codefox_oauth="))).toBe(true);
  });

  it("never parks another origin's address", async () => {
    const res = await start(`?callbackUrl=${encodeURIComponent("https://evil.example/settings")}`, "navigate");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("arctic_codefox_return="))).toBe(false);
  });
});
