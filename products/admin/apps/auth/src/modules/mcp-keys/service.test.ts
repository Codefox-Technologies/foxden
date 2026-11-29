import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashToken } from "@/common/crypto";
import { resetEnvCacheForTests } from "@/config/env";

/**
 * The one property of this module that is a security control rather than a
 * behaviour: an MCP key and a console session token are hashed under different
 * purposes, so a key leaked out of an MCP client's config file cannot be
 * presented as a session cookie — and vice versa.
 *
 * The database-backed paths (authenticate resolves a live `management` grant,
 * a suspended identity is refused, a revoked key is refused) need a real
 * Postgres and live in the integration suite.
 */

const ENV = {
  DATABASE_URL: "postgres://auth:auth@localhost:5432/codefox_auth",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  HOME_ORG_ID: "org_codefox",
};

const KEYS = Object.keys(ENV);
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(ENV)) process.env[k] = v;
  resetEnvCacheForTests();
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCacheForTests();
});

describe("an MCP key is not a session token", () => {
  it("hashes the same string differently under the two purposes", () => {
    const token = "cfa_the-same-bytes-either-way";
    expect(hashToken(token, "mcp")).not.toBe(hashToken(token, "session"));
  });

  it("is deterministic under its own purpose, or authentication could never look one up", () => {
    expect(hashToken("cfa_abc", "mcp")).toBe(hashToken("cfa_abc", "mcp"));
  });

  it("never returns the raw token in its hash", () => {
    const token = "cfa_secret-material";
    expect(hashToken(token, "mcp")).not.toContain("secret-material");
  });
});
