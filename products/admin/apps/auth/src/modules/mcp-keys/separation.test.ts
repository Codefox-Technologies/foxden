import { describe, expect, it } from "vitest";
import { hashToken } from "@/common/crypto";
import { authenticateSuiteKey, MCP_KEY_PREFIX } from "./service";

/**
 * A `cfa_` key (the console's own `/api/mcp`, retired) never opens
 * the suite gateway. Its rows still sit in the same table, so the prefix is the
 * first refusal: it returns before the database is asked, which a db that
 * throws on any use proves here. The second, the `resource` column in the WHERE
 * clause, is in tests/integration/mcp-suite-keys.test.ts against a real Postgres.
 */
const untouchable = new Proxy(
  {},
  {
    get() {
      throw new Error("the database must not be asked about a key of the wrong kind");
    },
  },
) as never;

describe("only a cfs_ key opens the gateway", () => {
  it("the suite gateway refuses a retired console key before any lookup", async () => {
    expect(await authenticateSuiteKey(untouchable, "cfa_abcdef")).toBeNull();
    expect(await authenticateSuiteKey(untouchable, "pmk_abcdef")).toBeNull();
    expect(await authenticateSuiteKey(untouchable, "eyJhbGciOi.x.y")).toBeNull();
  });

  it("the prefix is inside what is hashed, so the same random tail is two different keys", () => {
    process.env.APP_SECRET ??= "0123456789abcdef0123456789abcdef";
    process.env.DATABASE_URL ??= "postgres://a:a@localhost:5432/x";
    process.env.HOME_ORG_ID ??= "org_codefox";
    const tail = "same-random-tail";
    expect(hashToken(`${MCP_KEY_PREFIX.admin}${tail}`, "mcp")).not.toBe(hashToken(`${MCP_KEY_PREFIX.suite}${tail}`, "mcp"));
  });
});
