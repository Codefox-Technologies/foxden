import { afterEach, describe, expect, it, vi } from "vitest";

/* Who governs Culpeo's staff roles (`STAFF_MANAGED_BY`): the boot gate, and the page's side of it.
 *
 * The two modes are named here once: `culpeo` — Settings › Staff promotes and demotes, which is
 * what every install did before this switch existed and what a blank line still means — and
 * `admin`, where Codefox Admin's sign-in assertion carries the role and Culpeo's own People doors
 * refuse. The database half (the refusals, the sign-in fold and the lockout case) is
 * `tests/staff-governance.int.test.ts`; this file is what needs no database. */

const BASE = {
  APP_SECRET: "a-communications-test-secret-long-enough",  // the words form every sibling suite uses: long enough for the schema, and not shaped like a real key
  DATABASE_URL: "postgres://unused/communications_test",
  BASE_URL: "https://communications.example.test",
};

const original = process.env;
afterEach(() => {
  process.env = original;
  vi.resetModules();
});

/** A fresh `lib/config` — it caches the parse, so each case needs its own module instance. */
async function load(env: Record<string, string>) {
  // Both keys are stripped from the inherited environment first: a box that already has the
  // switch set would otherwise turn the "default" cases green for the wrong reason.
  const { STAFF_MANAGED_BY, CODEFOX_AUTH_ISSUER, ...inherited } = original;
  process.env = { ...inherited, ...BASE, ...env };
  vi.resetModules();
  return import("@/lib/config");
}

describe("who manages staff roles", () => {
  it("is Culpeo itself unless an operator said otherwise", async () => {
    const { config, centralStaffGovernance } = await load({});
    expect(config().STAFF_MANAGED_BY).toBe("culpeo");
    // The whole point of the default: an install that upgrades into this build governs its own
    // roles exactly as it did yesterday. A mode that arrived by upgrading would be a deploy
    // nobody consented to (AGENTS.md).
    expect(centralStaffGovernance()).toBeNull();
  });

  it("is still Culpeo when central sign-in is connected but nobody asked Admin to govern", async () => {
    // Connecting "Sign in with Codefox" is not consent to hand over the roles: the two are
    // separate decisions, and this is the pairing most installs will actually run.
    const { centralStaffGovernance } = await load({ CODEFOX_AUTH_ISSUER: "https://admin.example.test" });
    expect(centralStaffGovernance()).toBeNull();
  });

  it("is Codefox Admin when asked, at the issuer's address with no trailing slash", async () => {
    const { config, centralStaffGovernance } = await load({
      STAFF_MANAGED_BY: "admin",
      CODEFOX_AUTH_ISSUER: "https://admin.example.test/",
    });
    expect(config().STAFF_MANAGED_BY).toBe("admin");
    // The URL every refusal names, so an operator told "not here" is told where.
    expect(centralStaffGovernance()).toEqual({ adminUrl: "https://admin.example.test" });
  });

  it("refuses the boot when Admin is asked to govern and no assertion can arrive", async () => {
    // The assertion is the only thing that carries a role into this product. Without an issuer,
    // `admin` freezes every role where it stands with no door left to change it in either place —
    // an unadministrable instance. `config()` parses eagerly, so this is a boot failure.
    const { config } = await load({ STAFF_MANAGED_BY: "admin" });
    expect(() => config()).toThrow(/STAFF_MANAGED_BY=admin needs CODEFOX_AUTH_ISSUER/);
  });

  it("refuses a mode nobody implemented rather than falling back to one", async () => {
    const { config } = await load({ STAFF_MANAGED_BY: "fennec" });
    expect(() => config()).toThrow();
  });

  it("costs an undeclared environment nothing, because the switch is off there", async () => {
    // The regression this exists for. `centralStaffGovernance` is reached from `setUserRole` and
    // `provisionUser`, which predate the switch by a long way, and `config()` parses the whole
    // environment and throws on one that is not fully declared. Parsing it here made eleven cases
    // in `tests/auth.int.test.ts` and fourteen in `tests/knowledge.int.test.ts` — suites with
    // nothing to do with governance, which had never needed to declare APP_SECRET — fail on a
    // feature they had not turned on. An absent value is the schema's own default, so the answer
    // is knowable without the parse, and the mode must not make every future caller pay for it.
    // A genuinely empty environment: not one key declared, and the switch absent rather than
    // blank, so nothing here can be answering for the wrong reason.
    process.env = {} as NodeJS.ProcessEnv;
    expect("STAFF_MANAGED_BY" in process.env).toBe(false);
    vi.resetModules();
    const { centralStaffGovernance, config } = await import("@/lib/config");
    expect(centralStaffGovernance()).toBeNull();
    // And the parse really would have thrown, which is what makes the short-circuit the fix
    // rather than a coincidence.
    expect(() => config()).toThrow();
  });

  it("still refuses a misspelt value rather than reading it as off", async () => {
    // The other side of that short-circuit: it keys on the value being absent, not on it being
    // unrecognised, so anything present goes through the full parse and a typo is still a boot
    // failure. Reading "admni" as "Culpeo governs" would be the silent downgrade to avoid.
    const { centralStaffGovernance } = await load({ STAFF_MANAGED_BY: "admni" });
    expect(() => centralStaffGovernance()).toThrow();
  });
});

describe("who switches a person off and on", () => {
  // A connected product has no People controls of its own (product owner), and
  // Enable and Disable are the two that cannot simply go when Admin governs: on a box where the
  // access feed is unpaired or not enforcing, taking a person's access away in Admin ends nothing
  // here, so Disable is the only way to remove a leaver. `centralStatusGovernance` is that line.
  const ADMIN = { STAFF_MANAGED_BY: "admin", CODEFOX_AUTH_ISSUER: "https://admin.example.test/" };
  const FEED = { CODEFOX_AUTH_ORIGIN: "https://admin.example.test", CODEFOX_AUTH_FEED_SECRET: "a-feed-secret-of-at-least-thirty-two-characters" };

  async function load(env: Record<string, string>) {
    const { STAFF_MANAGED_BY, CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN, CODEFOX_AUTH_FEED_SECRET, CODEFOX_APEX, ACCESS_ENFORCEMENT, ...inherited } = original;
    process.env = { ...inherited, ...BASE, ...env };
    vi.resetModules();
    return import("@/lib/access/feed");
  }

  it("is Codefox Admin once it governs the people and its feed is enforced here", async () => {
    const { centralStatusGovernance } = await load({ ...ADMIN, ...FEED, ACCESS_ENFORCEMENT: "enforce" });
    expect(centralStatusGovernance()).toEqual({ adminUrl: "https://admin.example.test" });
  });

  it("stays Culpeo while Admin's switch would end nothing here", async () => {
    // Shadow is the default and what most boxes run: it logs what it would refuse and denies nobody.
    expect((await load({ ...ADMIN, ...FEED })).centralStatusGovernance()).toBeNull();
    expect((await load({ ...ADMIN, ...FEED, ACCESS_ENFORCEMENT: "off" })).centralStatusGovernance()).toBeNull();
    // Enforcing with no feed to enforce: the mode alone reaches nobody.
    expect((await load({ ...ADMIN, ACCESS_ENFORCEMENT: "enforce" })).centralStatusGovernance()).toBeNull();
  });

  it("stays Culpeo while Culpeo manages its own people, whatever the feed does", async () => {
    expect((await load({ ...FEED, ACCESS_ENFORCEMENT: "enforce" })).centralStatusGovernance()).toBeNull();
  });
});
