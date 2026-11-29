import { afterEach, describe, expect, it, vi } from "vitest";
import { resetEnvCacheForTests } from "@/config/env";
import { APP_IDS } from "@codefox/shared/contracts/events.ts";
import { APP_ROLE_VOCABULARY } from "@codefox/shared/auth/grants.ts";
import { NON_PROVISIONABLE_DOMAINS } from "@codefox/shared/tenancy/domains.ts";
import {
  checkedDomain,
  ensureHomeOrg,
  homeOrgAppsEnabled,
  homeOrgName,
  joinByDomainRefusal,
} from "./service";

/**
 * `ensureHomeOrg` used to hand-write this map, and it drifted: corsac shipped,
 * the literal was not revisited, and a fresh install's home org came up without
 * the product its own staff sign with. These assertions are the reason the
 * literal is now a derivation — they fail on the next app added without one.
 */
describe("homeOrgAppsEnabled", () => {
  it("enables every app that has roles to grant", () => {
    const expected = APP_IDS.filter((app) => APP_ROLE_VOCABULARY[app].length > 0);
    expect(Object.keys(homeOrgAppsEnabled()).sort()).toEqual([...expected].sort());
  });

  it("includes corsac", () => {
    expect(homeOrgAppsEnabled().corsac).toBe(true);
  });

  it("includes pulse now that it has roles to grant", () => {
    // The rule is "every app with a role vocabulary"; Pulse gained one when it
    // joined central sign-in, so a fresh home org comes up with it enabled.
    expect(homeOrgAppsEnabled()).toHaveProperty("pulse", true);
  });

  it("is all-true — the map records presence, never a disabled state", () => {
    expect(Object.values(homeOrgAppsEnabled()).every((v) => v === true)).toBe(true);
  });
});

/** FL-10: the company's email domain decides who joins without an invitation, so it is judged before it is stored. */
describe("checkedDomain", () => {
  it("keeps a real domain, normalized from what a person pastes", () => {
    expect(checkedDomain("acme.com")).toBe("acme.com");
    expect(checkedDomain(" @Acme.CO.uk ")).toBe("acme.co.uk");
    expect(checkedDomain("https://www.acme.io/about")).toBe("www.acme.io");
    expect(checkedDomain("xn--bcher-kva.example")).toBe("xn--bcher-kva.example");
  });

  it("treats blank as no domain", () => {
    expect(checkedDomain("")).toBeNull();
    expect(checkedDomain(null)).toBeNull();
    expect(checkedDomain(undefined)).toBeNull();
  });

  it.each(["acme", "localhost", "acme com", "acme..com", "-acme.com", "acme-.com", "acme.123", "acme_co.com", "owner@acme.com", "1.2.3.4"])(
    "refuses %s",
    (value) => {
      expect(() => checkedDomain(value)).toThrow(expect.objectContaining({ code: "invalid_domain" }));
    },
  );

  it("refuses a personal-mail provider, which would admit every account on it", () => {
    expect(() => checkedDomain("gmail.com")).toThrow(expect.objectContaining({ code: "invalid_domain" }));
    expect(() => checkedDomain("Outlook.com")).toThrow(/personal email provider/);
  });
});

/** FL-10 and FL-54: the name typed at `foxden init` is the one the home organization starts with. */
describe("homeOrgName", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCacheForTests();
  });
  const stub = (orgName: string | undefined) => {
    vi.stubEnv("APP_SECRET", "unit-test-secret-0123456789abcdef0123");
    vi.stubEnv("HOME_ORG_ID", "org_larkmoor_test");
    vi.stubEnv("DATABASE_URL", "postgres://unit:unit@localhost:5432/unit_test");
    vi.stubEnv("APP_ORIGIN", "https://admin.larkmoor.test");
    vi.stubEnv("ORG_NAME", orgName);
    resetEnvCacheForTests();
  };

  it("takes the installer's ORG_NAME over the email's domain", () => {
    stub("Larkmoor Test");
    expect(homeOrgName("larkmoor.test")).toBe("Larkmoor Test");
  });

  it("falls back to the domain, then a placeholder, when ORG_NAME is blank", () => {
    stub("  ");
    expect(homeOrgName("Larkmoor.TEST")).toBe("larkmoor.test");
    expect(homeOrgName(null)).toBe("Home organization");
  });
});

/**
 * A new install's first organization, made by the real `ensureHomeOrg` against a database with no rows: every
 * read answers nothing, and the one insert is kept.
 */
function emptyDatabase() {
  const inserted: Record<string, unknown>[] = [];
  const nothing = { from: () => nothing, where: () => nothing, limit: async () => [] };
  const db = {
    select: () => nothing,
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        inserted.push(row);
        return { returning: async () => [row] };
      },
    }),
  };
  return { db: db as never, inserted };
}

describe("ensureHomeOrg on a new install", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetEnvCacheForTests();
  });

  it("starts with joining by domain off: nobody on the installer's domain is let in before an Owner says so", async () => {
    vi.stubEnv("APP_SECRET", "unit-test-secret-0123456789abcdef0123");
    vi.stubEnv("HOME_ORG_ID", "org_northstar_example");
    vi.stubEnv("DATABASE_URL", "postgres://unit:unit@localhost:5432/unit_test");
    vi.stubEnv("APP_ORIGIN", "https://admin.northstar.test");
    resetEnvCacheForTests();
    const { db, inserted } = emptyDatabase();
    const org = await ensureHomeOrg(db, "Northstar.Example");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ id: "org_northstar_example", kind: "home", domain: "northstar.example", autoProvision: false });
    expect(org.autoProvision).toBe(false);
  });
});

describe("joinByDomainRefusal", () => {
  it("lets a company's own domain be turned on", () => {
    expect(joinByDomainRefusal("acme.com", true)).toBeNull();
  });

  it.each(["gmail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com", "proton.me"])(
    "attack: refuses %s, where anybody can get an address, in a sentence that names it",
    (domain) => {
      expect(joinByDomainRefusal(domain, true)).toContain(`${domain} is a public mail domain`);
    },
  );

  it("reads the suite's one list of public mail domains, every entry of it", () => {
    for (const domain of NON_PROVISIONABLE_DOMAINS) expect(joinByDomainRefusal(domain, true)).not.toBeNull();
  });

  it("says nothing while joining by domain is off, or there is no domain", () => {
    expect(joinByDomainRefusal("gmail.com", false)).toBeNull();
    expect(joinByDomainRefusal(null, true)).toBeNull();
  });
});
