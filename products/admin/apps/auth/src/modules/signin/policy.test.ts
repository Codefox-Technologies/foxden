import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import { allowedDomains } from "./policy";

/**
 * The door policy, tested against the environment rather than the database.
 *
 * `allowedDomains` is the half that decides who is admitted *without* an
 * invitation, and it is the half a misconfiguration can silently widen — so
 * both the parsing and, more importantly, the fallback are pinned here.
 */

const KEYS = ["SIGNIN_ALLOWED_DOMAINS", "DATABASE_URL", "APP_SECRET", "HOME_ORG_ID"] as const;
const VALID = {
  DATABASE_URL: "postgres://auth:auth@localhost:5432/codefox_auth",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  HOME_ORG_ID: "org_codefox_ai",
};

let saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};

/** A stand-in for the one query `allowedDomains` makes when unconfigured. */
function dbReturningHomeDomain(domain: string | null) {
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => (domain === null ? [{ domain: null }] : [{ domain }]),
        }),
      }),
    }),
  } as never;
}

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, VALID);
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

describe("allowedDomains", () => {
  it("parses a configured list, trimming and lowercasing", () => {
    process.env.SIGNIN_ALLOWED_DOMAINS = " Codefox.ai , example.com ";
    resetEnvCacheForTests();
    return expect(allowedDomains(dbReturningHomeDomain(null))).resolves.toEqual([
      "codefox.ai",
      "example.com",
    ]);
  });

  it("falls back to the home organization's own domain", async () => {
    await expect(allowedDomains(dbReturningHomeDomain("codefox.ai"))).resolves.toEqual([
      "codefox.ai",
    ]);
  });

  it("attack: unconfigured must mean invitation-only, never open to everyone", async () => {
    // The failure mode of a missing value decides what a fresh or half-migrated
    // deployment does. An empty list makes `mayAttemptSignIn` fall through to
    // "invitation or existing identity", so nobody self-provisions — loud and
    // safe. A wildcard would make the console's public sign-in URL an
    // identity-creation endpoint for every Google account in the world, quietly.
    await expect(allowedDomains(dbReturningHomeDomain(null))).resolves.toEqual([]);
  });

  it("attack: a free-mail home domain admits nobody by domain", async () => {
    // A box that recorded gmail.com as its home domain before boot refused it.
    await expect(allowedDomains(dbReturningHomeDomain("gmail.com"))).resolves.toEqual([]);
  });

  it("does not treat an empty string as a configured list", async () => {
    // `SIGNIN_ALLOWED_DOMAINS=` in a .env is a present variable with no value.
    // Reading it as a list would produce [""], and `[""].includes(domainOf(x))`
    // is false for every real address — so every sign-in would be refused with
    // a message about domains, for a variable the operator thought was unset.
    process.env.SIGNIN_ALLOWED_DOMAINS = "";
    resetEnvCacheForTests();
    await expect(allowedDomains(dbReturningHomeDomain("codefox.ai"))).resolves.toEqual([
      "codefox.ai",
    ]);
  });
});
