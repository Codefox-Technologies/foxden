import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The readiness body carries the build stamp CI baked into the image (`GIT_SHA`, `BUILD_NUMBER`, `BUILD_TIME`,
 * `APP_VERSION`) beside the commit the updater's gate compares. The database is a stub that answers.
 */

vi.mock("@/lib/db/client", () => ({ getDb: () => ({ execute: async () => [] }) }));

const { GET } = await import("./route");

afterEach(() => vi.unstubAllEnvs());

describe("GET /api/health", () => {
  it("reports the commit, and the build said the way a person reads it", async () => {
    vi.stubEnv("GIT_SHA", "a".repeat(40));
    vi.stubEnv("BUILD_NUMBER", "143");
    vi.stubEnv("BUILD_TIME", "2026-11-05T11:45:00Z");
    vi.stubEnv("APP_VERSION", "0.1.0");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      version: "a".repeat(40),
      build: 143,
      release: "0.1.0.143",
      builtAt: "2026-11-05T11:45:00Z",
    });
  });

  it("says null for all four of an image nobody stamped", async () => {
    for (const key of ["GIT_SHA", "BUILD_NUMBER", "BUILD_TIME", "APP_VERSION"]) vi.stubEnv(key, "");
    expect(await (await GET()).json()).toEqual({ ok: true, version: null, build: null, release: null, builtAt: null });
  });
});
