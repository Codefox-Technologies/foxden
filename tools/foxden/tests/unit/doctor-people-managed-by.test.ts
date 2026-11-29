/** Doctor's `people-managed-by` row: Fennec with PEOPLE_MANAGED_BY=admin refuses to boot unless Admin is paired and enforcing. */
import { describe, expect, test } from "bun:test";
import { checkPeopleManagedBy } from "../../src/commands/doctor/checks.ts";
import type { Facts } from "../../src/commands/doctor/facts.ts";
import { loadManifest } from "../../src/manifest/load.ts";

const fennec = loadManifest("fennec");
const facts = (envValues: Record<string, string>, envFileExists = true) => ({ envFileExists, envValues }) as unknown as Facts;
const PAIRED = {
  PEOPLE_MANAGED_BY: "admin",
  CODEFOX_AUTH_ISSUER: "https://admin.example.com",
  CODEFOX_AUTH_ORIGIN: "https://admin.example.com",
  CODEFOX_AUTH_FEED_SECRET: "a".repeat(64),
  ACCESS_ENFORCEMENT: "enforce",
};

describe("people-managed-by", () => {
  test("no row unless the product declares the key, is installed and says admin", () => {
    expect(checkPeopleManagedBy(facts({}), fennec)).toBeNull();
    expect(checkPeopleManagedBy(facts({ PEOPLE_MANAGED_BY: "fennec" }), fennec)).toBeNull();
    expect(checkPeopleManagedBy(facts(PAIRED, false), fennec)).toBeNull();
    expect(checkPeopleManagedBy(facts(PAIRED), loadManifest("communications"))).toBeNull();
  });

  test("paired and enforcing passes", () => {
    expect(checkPeopleManagedBy(facts(PAIRED), fennec)).toMatchObject({ id: "people-managed-by", status: "pass" });
  });

  test("admin without enforce or the pairing keys warns, naming each, with both ways out", () => {
    const row = checkPeopleManagedBy(facts({ ...PAIRED, ACCESS_ENFORCEMENT: "shadow", CODEFOX_AUTH_FEED_SECRET: "" }), fennec)!;
    expect(row.status).toBe("warn");
    expect(row.observed).toContain("CODEFOX_AUTH_FEED_SECRET");
    expect(row.observed).toContain("ACCESS_ENFORCEMENT=enforce");
    expect(row.observed).not.toContain("CODEFOX_AUTH_ISSUER");
    expect(row.fix).toContain("foxden init --products fennec,admin");
    expect(row.fix).toContain("foxden config set PEOPLE_MANAGED_BY fennec --product fennec");
  });
});
