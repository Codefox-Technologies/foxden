import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The route's only collaborator is the db client, whose module builds a pool
// from typed env at import time — mock it so the test needs no database.
const execute = vi.hoisted(() => vi.fn());
vi.mock("@/db/client", () => ({ db: { execute } }));

import { GET } from "./route";

const KEYS = ["GIT_SHA", "BUILD_NUMBER", "BUILD_TIME", "APP_VERSION"] as const;

describe("GET /api/health", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    execute.mockReset();
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("reports the stamped sha as `version` when healthy", async () => {
    process.env.GIT_SHA = "abc1234";
    execute.mockResolvedValueOnce(undefined);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "abc1234", build: null, release: null, builtAt: null });
  });

  it("carries the build number, release and build time beside the sha", async () => {
    process.env.GIT_SHA = "abc1234";
    process.env.BUILD_NUMBER = "42";
    process.env.BUILD_TIME = "2026-11-05T10:00:00Z";
    process.env.APP_VERSION = "0.1.0";
    execute.mockResolvedValueOnce(undefined);
    const raw = await (await GET()).text();
    expect(raw).toContain('"version":"abc1234"');
    expect(JSON.parse(raw)).toEqual({
      ok: true,
      version: "abc1234",
      build: 42,
      release: "0.1.0.42",
      builtAt: "2026-11-05T10:00:00Z",
    });
  });

  it("reports version:null on an unstamped build (local dev)", async () => {
    execute.mockResolvedValueOnce(undefined);
    const res = await GET();
    expect(await res.json()).toMatchObject({ ok: true, version: null });
  });

  it("keeps the version on the 503 body when the db is unreachable", async () => {
    process.env.GIT_SHA = "abc1234";
    execute.mockRejectedValueOnce(new Error("down"));
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, version: "abc1234" });
  });
});
