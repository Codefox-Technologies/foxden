import { describe, expect, it } from "vitest";
import { deriveSubkey } from "../src/env/derive.ts";
import {
  SUITE_FACT_KEYS,
  SUITE_LINKS,
  SUITE_PROJECTED_KEYS,
  suiteFactKeyFor,
  internalSecret,
  ssoEnabled,
  suiteLink,
} from "../src/env/suite.ts";

const BOX_KEY = "b".repeat(64);
const EXPLICIT = "e".repeat(40);
const SUITE = "recall,fennec,corsac,pampas,pulse,management";

describe("ssoEnabled", () => {
  it("is a decision: listed in CODEFOX_SSO, or the legacy issuer set — never an apex", () => {
    expect(ssoEnabled("corsac", { CODEFOX_SSO: "fennec,corsac" })).toBe(true);
    expect(ssoEnabled("pampas", { CODEFOX_SSO: "fennec,corsac" })).toBe(false);
    expect(ssoEnabled("pampas", { CODEFOX_AUTH_ISSUER: "https://admin.example.com" })).toBe(true);
    expect(ssoEnabled("pampas", { CODEFOX_APEX: "example.com", CODEFOX_SUITE: SUITE, CODEFOX_BOX_KEY: BOX_KEY })).toBe(false);
  });
});

describe("suiteLink", () => {
  const base = { CODEFOX_APEX: "example.com" };

  it("stays off with an apex alone, a box key alone, or membership alone", () => {
    expect(suiteLink("feed:fennec", "fennec", base)).toBeNull();
    expect(suiteLink("feed:fennec", "fennec", { ...base, CODEFOX_BOX_KEY: BOX_KEY })).toBeNull();
    expect(suiteLink("feed:fennec", "fennec", { ...base, CODEFOX_SUITE: SUITE })).toBeNull();
  });

  it("stays off when the peer is not a member", () => {
    expect(suiteLink("feed:fennec", "fennec", { ...base, CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "fennec" })).toBeNull();
  });

  it("derives the same secret at both ends once both are members and the box has a key", () => {
    const env = { ...base, CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: SUITE };
    const product = suiteLink("feed:fennec", "fennec", env)!;
    const admin = suiteLink("feed:fennec", "management", env)!;
    expect(product).toEqual({ peer: "management", origin: "https://admin.example.com", secret: admin.secret, source: "derived" });
    expect(admin.origin).toBe("https://crm.example.com");
    expect(admin.secret).toBe(deriveSubkey(BOX_KEY, "feed:fennec"));
  });

  it("lets a hand-wired secret win at that end, on a box that never adopted a suite", () => {
    expect(suiteLink("webhook:recall-fennec", "recall", { CRM_WEBHOOK_SECRET: EXPLICIT })).toEqual({
      peer: "fennec",
      origin: null,
      secret: EXPLICIT,
      source: "explicit",
    });
    expect(
      suiteLink("feed:pampas", "management", { ...base, CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: SUITE, FEED_SECRET_PAMPAS: EXPLICIT })!
        .source,
    ).toBe("explicit");
  });

  it("picks the right bug-intake link when Pulse names the sender", () => {
    const env = { ...base, CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: SUITE };
    expect(suiteLink("bug-intake", "pulse", env, "corsac")!.peer).toBe("corsac");
    expect(suiteLink("bug-intake", "corsac", env)!.secret).toBe(suiteLink("bug-intake", "pulse", env, "corsac")!.secret);
  });

  it("refuses a purpose this product is not part of — a typo must not read as 'off'", () => {
    expect(() => suiteLink("handoff:fennec-pulse", "corsac", {})).toThrow(/No suite link/);
  });

  it("keeps the table consistent: two different apps, legacy keys only for those apps", () => {
    for (const link of SUITE_LINKS) {
      expect(link.apps[0]).not.toBe(link.apps[1]);
      for (const app of Object.keys(link.legacy)) expect(link.apps).toContain(app);
    }
  });

  it("pins every purpose's derivation — both ends of a link ship in different images", () => {
    const purposes = [...new Set(SUITE_LINKS.map((l) => l.purpose))].sort();
    expect(Object.fromEntries(purposes.map((p) => [p, deriveSubkey("a".repeat(64), p)]))).toMatchInlineSnapshot(`
      {
        "bug-intake": "ii3l5U2nLim9pQEN7Zi7z6WPOHcQDciQNl_C0sQoTZQ",
        "events:corsac-fennec": "HGu4IOBGY3nz6qDvUJa7nV59aE4wVAyceOn5U99tHXo",
        "feed:cape": "Vj85_h4LuJbd7HgO7no-VGqzP5cBX6hcHLf76M0meAg",
        "feed:communications": "xeji9GPzIsv65uVvCxmIuxAA6m5YU21lNUI9fopF2IQ",
        "feed:corsac": "zPU0K_eorIHcI6ZSpbo4dgRw-qqDcbjha2xWva6oOVY",
        "feed:fennec": "OVc9p-Ugr7HqHrEUrq-Xr9-NJLyaHjVzl8OSFm_lJa0",
        "feed:library": "T8yTT09AjQJr1lFuoY062LVVfXTKCLB9HxFE6hvi5r8",
        "feed:pampas": "wxPCFoVrlNER7MvTptYn-q-Iqzlh8J55I6wGZbus3io",
        "feed:pulse": "rGE2-OnPXjGAy9uH1cCxdF8xsFCBHA6AtdMOG__sKus",
        "feed:recall": "P1OYqUnDaUl7IMJb52AgIPTRRiFu2ga6s4efmBiZsAo",
        "files:communications": "W8rcVU0PluhP_VQEbkQ_NCzjhP4XSEXqslM8vcK9zpc",
        "files:corsac": "Zr6ug73Hwi7e5v6GhanSEHO78KHPGfZsgcipGSMomH0",
        "files:fennec": "SLrVuSWR_C_K6L4wJBr8Bi1DOjsrrJM6WLPtwAn1e8g",
        "files:management": "SbMQ0XtKUJvphCRzbkEc0HZqZ1Y51G8CR7nJyV_9DBY",
        "files:pampas": "MabGoUd2lVadbjjVY0qPIDGh_m9npmLEJZubjPNMsF4",
        "handoff:fennec-pulse": "J5cnGBAjKMbmTH4V5U9b8PJxZfhMK2daNPZDyqcIBfo",
        "webhook:recall-fennec": "dvp7htzQCE8U2uL-GGddSlzsEGgzgO2hZ0x4kZyUOX8",
        "website:pampas-fennec": "Mj0UIfZcj6BuvKRuOpkEnXnY9o8nhmWRUnaH_dgaIhc",
      }
    `);
  });
});

describe("internalSecret", () => {
  it("prefers the legacy key, then derives, then leaves the caller's refusal in place", () => {
    expect(internalSecret("recall:bot-service", "BOT_SERVICE_SECRET", { BOT_SERVICE_SECRET: EXPLICIT })).toBe(EXPLICIT);
    expect(internalSecret("recall:bot-service", "BOT_SERVICE_SECRET", { CODEFOX_BOX_KEY: BOX_KEY })).toBe(
      deriveSubkey(BOX_KEY, "recall:bot-service"),
    );
    expect(internalSecret("recall:bot-service", "BOT_SERVICE_SECRET", {})).toBeUndefined();
  });
});

describe("SUITE_FACT_KEYS", () => {
  it("holds no key that encrypts one product's stored data", () => {
    for (const k of ["APP_SECRET", "AUTH_SECRET", "BETTER_AUTH_SECRET", "CALENDAR_TOKEN_KEY", "POSTGRES_PASSWORD"]) {
      expect(SUITE_FACT_KEYS).not.toContain(k);
    }
  });
});

describe("the widened facts", () => {
  it("holds the shared sign-in clients, sender and Admin's vendor key, and never a per-product secret or the issuer", () => {
    for (const k of ["ENTRA_CLIENT_ID", "EMAIL_FROM", "ANTHROPIC_API_KEY"]) expect(SUITE_FACT_KEYS).toContain(k);
    // AI goes only through Admin: no product AI key or model is a suite fact any more.
    for (const k of ["AI_API_KEY", "AI_BASE_URL", "AI_PROVIDER", "AI_MODEL_FAST", "AI_MODEL_BEST"]) expect(SUITE_FACT_KEYS).not.toContain(k);
    // The issuer switches a product's sign-in: a decision (CODEFOX_SSO), never a default a shared file brings.
    expect(SUITE_FACT_KEYS).not.toContain("CODEFOX_AUTH_ISSUER");
  });

  it("never projects the box key, the member list or the SSO list into a product", () => {
    for (const k of ["CODEFOX_BOX_KEY", "CODEFOX_SUITE", "CODEFOX_SSO"]) expect(SUITE_PROJECTED_KEYS).not.toContain(k);
    expect(SUITE_PROJECTED_KEYS).toContain("GOOGLE_CLIENT_ID");
  });

  it("holds the two things step 5 made one fact: the company's name and the registry pull pair", () => {
    for (const k of ["ORG_NAME", "UPDATER_REGISTRY_USERNAME", "UPDATER_REGISTRY_TOKEN"]) {
      expect(SUITE_FACT_KEYS).toContain(k);
      expect(SUITE_PROJECTED_KEYS).toContain(k);
    }
    // The attack this names: a blanket `admin` written into a product that is not paired with Admin, which then
    // refuses to boot, or enforced before its shadow log was read. Handing people over stays a per-product step.
    expect(SUITE_FACT_KEYS).not.toContain("PEOPLE_MANAGED_BY");
    expect(SUITE_FACT_KEYS).not.toContain("STAFF_MANAGED_BY");
    expect(suiteFactKeyFor("recall", "UPDATER_REGISTRY_TOKEN")).toBe("RECALL_REGISTRY_TOKEN");
    expect(suiteFactKeyFor("corsac", "UPDATER_REGISTRY_TOKEN")).toBe("UPDATER_REGISTRY_TOKEN");
  });
});
