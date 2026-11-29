import { describe, expect, it } from "vitest";
import { dbHealth } from "../src/http/health.ts";

/**
 * The shape is what `packages/updater/update.sh` and `foxden status` parse,
 * so these assert the contract rather than the implementation: 200 + an `ok`
 * boolean + a top-level `version` string on the happy path, 503 when the
 * database is unreachable, and compact JSON (the updater reads `version` with
 * a `sed` expecting `"version":"<sha>"`, no space after the colon).
 */

describe("dbHealth", () => {
  it("answers 200 {ok:true,version} when the probe resolves", async () => {
    const res = await dbHealth(async () => 1, "a".repeat(40));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "a".repeat(40) });
  });

  it("answers 503 {ok:false} when the probe throws", async () => {
    const res = await dbHealth(async () => {
      throw new Error("connection refused");
    }, "abc");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, version: "abc" });
  });

  it("leaks nothing about the failure: the error message never reaches the body", async () => {
    const res = await dbHealth(async () => {
      throw new Error("password authentication failed for user postgres");
    }, null);
    expect(await res.text()).not.toContain("postgres");
  });

  it("serialises version the way update.sh's sed reads it", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const body = await (await dbHealth(async () => 1, sha)).text();
    expect(body).toContain(`"version":"${sha}"`);
    expect(/.*"version":"([^"]*)".*/.exec(body)?.[1]).toBe(sha);
  });

  it("carries version null on an unstamped build without dropping the key", async () => {
    expect(await (await dbHealth(async () => 1, null)).json()).toEqual({ ok: true, version: null });
  });

  it("never lets extra override ok or version, so version stays the only key of that name", async () => {
    const text = await (await dbHealth(async () => 1, "abc", { extra: () => ({ ok: false, version: "evil" }) })).text();
    expect(text).toBe('{"ok":true,"version":"abc"}');
  });

  it("fails like the probe when extra throws, keeping version and leaking nothing (the hand-rolled routes sent err.message)", async () => {
    const res = await dbHealth(async () => 1, "abc", {
      extra: async () => {
        throw new Error('relation "job_outbox" does not exist');
      },
    });
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"ok":false,"version":"abc"}');
  });

  it("answers 503 with the fields still reported when ready says no", async () => {
    const res = await dbHealth(async () => 1, "abc", { extra: () => ({ db: true, sealCert: false }), ready: (f) => f.sealCert === true });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, version: "abc", db: true, sealCert: false });
  });

  it("reports the product's unavailable fields, never the error, when the probe throws", async () => {
    const res = await dbHealth(
      async () => {
        throw new Error("ECONNREFUSED 10.0.0.5:5432");
      },
      "abc",
      { extra: () => ({ db: true }), unavailable: () => ({ db: false }) },
    );
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('{"ok":false,"version":"abc","db":false}');
  });
});
