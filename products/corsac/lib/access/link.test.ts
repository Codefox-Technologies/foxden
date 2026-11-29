import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signBody } from "@codefox/shared/contracts/hmac.ts";

const SECRET = "s".repeat(32);
const configure = () => {
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
};

beforeEach(() => {
  vi.resetModules(); // env() caches on first read
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = "http://localhost:3000";
  process.env.ORG_NAME = "Codefox";
  process.env.EMAIL_BACKEND = "none";
  delete process.env.CODEFOX_AUTH_ORIGIN;
  delete process.env.CODEFOX_AUTH_FEED_SECRET;
});
afterEach(() => vi.unstubAllGlobals());

describe("reportIdentityLink", () => {
  it("signs the exact bytes it sends", async () => {
    configure();
    const seen: { url?: string; init?: RequestInit } = {};
    // The first request: an accepted link is followed by the feed read that folds it (`refreshNow`).
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      seen.url ??= String(url);
      seen.init ??= init;
      return new Response(null, { status: 200 });
    });

    const { reportIdentityLink } = await import("./link");
    await reportIdentityLink({ provider: "google", subject: "sub-1" }, "usr_1");

    expect(seen.url).toBe("https://admin.example.com/api/apps/link");
    const body = seen.init!.body as string;
    expect(JSON.parse(body)).toEqual({
      app: "corsac", provider: "google", subject: "sub-1", externalUserId: "usr_1",
    });
    const headers = seen.init!.headers as Record<string, string>;
    const ts = headers["x-codefox-timestamp"];
    expect(ts).toMatch(/^\d+$/);
    // Signed over the bytes actually sent: re-serializing the parsed object on
    // either side reorders keys and the signature stops matching.
    expect(headers["x-codefox-signature"]).toBe(signBody(`${ts}.${body}`, SECRET));
  });

  it("no-ops when the console is not configured", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { reportIdentityLink } = await import("./link");
    await reportIdentityLink({ provider: "google", subject: "sub-1" }, "usr_1");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("swallows a refusal and a network failure — signing in must not depend on the console", async () => {
    configure();
    const { reportIdentityLink } = await import("./link");
    vi.stubGlobal("fetch", async () => new Response(null, { status: 500 }));
    await expect(reportIdentityLink({ provider: "google", subject: "s" }, "usr_1")).resolves.toBeUndefined();
    vi.stubGlobal("fetch", async () => {
      throw new Error("ECONNREFUSED");
    });
    await expect(reportIdentityLink({ provider: "google", subject: "s" }, "usr_1")).resolves.toBeUndefined();
  });
});
