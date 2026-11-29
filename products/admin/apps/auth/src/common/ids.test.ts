import { describe, expect, it } from "vitest";
import { newId, orgIdFromSlug } from "./ids";

describe("newId", () => {
  it("is prefixed and self-describing", () => {
    expect(newId("idn")).toMatch(/^idn_[0-9a-z]+$/);
    expect(newId("grt")).toMatch(/^grt_[0-9a-z]+$/);
  });

  it("does not collide across a burst", () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newId("idn")));
    expect(ids.size).toBe(2000);
  });

  it("stays inside the character class org ids are validated against", () => {
    // `HOME_ORG_ID` is checked with ^org_[a-z0-9_]+$. An id generator that
    // could emit an uppercase letter or a hyphen would make that check
    // something operators route around rather than something they satisfy.
    for (let i = 0; i < 200; i += 1) {
      expect(newId("org")).toMatch(/^org_[a-z0-9_]+$/);
    }
  });
});

describe("orgIdFromSlug", () => {
  it("produces a readable id inside the validated shape", () => {
    expect(orgIdFromSlug("Codefox")).toBe("org_codefox");
    expect(orgIdFromSlug("Acme Corp.")).toBe("org_acme_corp");
    expect(orgIdFromSlug("  spaced  out  ")).toBe("org_spaced_out");
  });

  it("attack: separator smuggling — punctuation cannot escape the id shape", () => {
    // A slug is admin-supplied and lands in env, runbooks and URLs. Anything
    // that survived normalization here would show up in a comparison against
    // HOME_ORG_ID.
    expect(orgIdFromSlug("../../etc/passwd")).toBe("org_etc_passwd");
    expect(orgIdFromSlug("a'; DROP TABLE orgs; --")).toBe("org_a_drop_table_orgs");
    expect(orgIdFromSlug("Ünïcodé")).toBe("org_n_cod");
  });

  it("refuses a slug that normalizes to nothing rather than returning `org_`", () => {
    // `org_` would compare equal to a truncated id and read as "some org".
    expect(() => orgIdFromSlug("///")).toThrow();
    expect(() => orgIdFromSlug("   ")).toThrow();
  });
});
