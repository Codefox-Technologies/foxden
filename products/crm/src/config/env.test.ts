import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHONE_REGIONS, businessClockChosen, businessHolidays, businessTimeZone, phoneRegion, resolveEnv, transcriptionSwitchWarning } from "@/config/env";
import { rememberStoredPhoneRegion } from "@/common/phone-regions";
import { rememberStoredTimeZone } from "@/common/time-zone";

/**
 * Issue #1009, Fennec A: the keys this file stopped reading (hardcoded at what
 * production ran) and the two it now infers when unset. The equivalence block
 * is the point — production's `.env` minus the killed lines has to come out as
 * the same effective configuration it runs today.
 */

const BASE = {
  DATABASE_URL: "postgres://crm:pw@db:5432/codefox_crm",
  APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
};

describe("GOOGLE_PROVIDER inference", () => {
  const pair = { GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };

  it("is google when the client pair is set", () => {
    expect(resolveEnv({ ...BASE, ...pair, NODE_ENV: "production" }).GOOGLE_PROVIDER).toBe("google");
    expect(resolveEnv({ ...BASE, ...pair, NODE_ENV: "development" }).GOOGLE_PROVIDER).toBe("google");
  });

  it("serves sample data only in development", () => {
    expect(resolveEnv({ ...BASE, NODE_ENV: "development" }).GOOGLE_PROVIDER).toBe("mock");
    expect(resolveEnv({ ...BASE, NODE_ENV: "production" }).GOOGLE_PROVIDER).toBe("off");
    expect(resolveEnv({ ...BASE, NODE_ENV: "test" }).GOOGLE_PROVIDER).toBe("off");
  });

  it("lets an explicit value win, a blank line counting as unset", () => {
    expect(resolveEnv({ ...BASE, ...pair, NODE_ENV: "production", GOOGLE_PROVIDER: "off" }).GOOGLE_PROVIDER).toBe("off");
    expect(resolveEnv({ ...BASE, NODE_ENV: "production", GOOGLE_PROVIDER: "mock" }).GOOGLE_PROVIDER).toBe("mock");
    expect(resolveEnv({ ...BASE, NODE_ENV: "production", GOOGLE_PROVIDER: "" }).GOOGLE_PROVIDER).toBe("off");
  });

  it("does not treat half a client as configured", () => {
    expect(resolveEnv({ ...BASE, NODE_ENV: "production", GOOGLE_CLIENT_ID: "id" }).GOOGLE_PROVIDER).toBe("off");
  });

  // The example shipped `mock`, and an install copies it (soft-launch test). It names no provider, so a
  // customer's box keeps Google off until the client pair is set, and `npm run dev` still gets the sample data.
  it("is named by no value in the example a new install copies", () => {
    const example = readFileSync(fileURLToPath(new URL("../../.env.example", import.meta.url)), "utf8");
    const line = /^GOOGLE_PROVIDER=(.*)$/m.exec(example);
    expect(line?.[1]).toBe("");
    expect(resolveEnv({ ...BASE, GOOGLE_PROVIDER: line?.[1], NODE_ENV: "production" }).GOOGLE_PROVIDER).toBe("off");
    expect(resolveEnv({ ...BASE, GOOGLE_PROVIDER: line?.[1], NODE_ENV: "development" }).GOOGLE_PROVIDER).toBe("mock");
  });
});

describe("MCP_ALLOWED_HOSTS inference", () => {
  it("is the host of APP_ORIGIN in production", () => {
    const e = resolveEnv({ ...BASE, NODE_ENV: "production", APP_ORIGIN: "https://crm.codefox.ai" });
    expect(e.MCP_ALLOWED_HOSTS).toBe("crm.codefox.ai,crm.codefox.ai:443");
  });

  it("keeps an explicit port as the only entry", () => {
    const e = resolveEnv({ ...BASE, NODE_ENV: "production", APP_ORIGIN: "http://crm.example.test:8080" });
    expect(e.MCP_ALLOWED_HOSTS).toBe("crm.example.test:8080");
  });

  it("stays off outside production", () => {
    expect(resolveEnv({ ...BASE, NODE_ENV: "development" }).MCP_ALLOWED_HOSTS).toBeUndefined();
  });

  it("lets an explicit value win", () => {
    const e = resolveEnv({
      ...BASE,
      NODE_ENV: "production",
      APP_ORIGIN: "https://crm.codefox.ai",
      MCP_ALLOWED_HOSTS: "mcp.example.test",
    });
    expect(e.MCP_ALLOWED_HOSTS).toBe("mcp.example.test");
  });
});

/**
 * The working hours are an instance setting, so the schema is what stands
 * between a typo and a day that silently runs 09:00-18:00 anyway: a malformed
 * value is a startup error, exactly as BUSINESS_TIMEZONE's is.
 */
describe("BUSINESS_HOURS", () => {
  it("refuses anything but HH:MM-HH:MM with the start before the end", () => {
    for (const hours of ["20:00-09:00", "9-18", "25:00-26:00", "09:00-09:00", "9:00-18:00", "09:00-18:00-20:00"]) {
      expect(() => resolveEnv({ ...BASE, BUSINESS_HOURS: hours }), hours).toThrow(/BUSINESS_HOURS/);
    }
  });

  it("takes a well-formed day, and reads a blank line as unset", () => {
    expect(resolveEnv({ ...BASE, BUSINESS_HOURS: "09:00-20:00" }).BUSINESS_HOURS).toBe("09:00-20:00");
    expect(resolveEnv({ ...BASE, BUSINESS_HOURS: "00:00-23:59" }).BUSINESS_HOURS).toBe("00:00-23:59");
    expect(resolveEnv({ ...BASE, BUSINESS_HOURS: "" }).BUSINESS_HOURS).toBeUndefined();
  });
});

describe("SEED_OWNER_EMAIL", () => {
  it("reads a blank or whitespace-only line as unset, and ignores a typo with a warning", () => {
    expect(resolveEnv({ ...BASE, SEED_OWNER_EMAIL: "" }).SEED_OWNER_EMAIL).toBeUndefined();
    expect(resolveEnv({ ...BASE, SEED_OWNER_EMAIL: "   " }).SEED_OWNER_EMAIL).toBeUndefined();
    expect(resolveEnv({ ...BASE, SEED_OWNER_EMAIL: " Owner@Example.org " }).SEED_OWNER_EMAIL).toBe("owner@example.org");
    // A typo on a running box must not stop it from starting.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(resolveEnv({ ...BASE, SEED_OWNER_EMAIL: "owner@" }).SEED_OWNER_EMAIL).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/SEED_OWNER_EMAIL/));
    warn.mockRestore();
  });
});

/**
 * Public holidays are dates, so the schema refuses one that does not exist
 * rather than letting it roll over into March. And every box that never sets
 * the variable — production among them — must still boot.
 */
describe("BUSINESS_HOLIDAYS", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses anything but real YYYY-MM-DD dates", () => {
    for (const dates of ["2026-02-30", "12-25", "2026/12/25", "soon", "2026-12-02,2026-13-01"]) {
      expect(() => resolveEnv({ ...BASE, BUSINESS_HOLIDAYS: dates }), dates).toThrow(/BUSINESS_HOLIDAYS/);
    }
  });

  it("never fails a boot that leaves it unset or blank", () => {
    expect(resolveEnv({ ...BASE }).BUSINESS_HOLIDAYS).toBeUndefined();
    expect(resolveEnv({ ...BASE, BUSINESS_HOLIDAYS: "" }).BUSINESS_HOLIDAYS).toBeUndefined();
    // Only separators, or a trailing comma: the empty parts are dropped.
    expect(() => resolveEnv({ ...BASE, BUSINESS_HOLIDAYS: " , " })).not.toThrow();
    expect(resolveEnv({ ...BASE, BUSINESS_HOLIDAYS: "2026-12-02, 2026-12-03," }).BUSINESS_HOLIDAYS).toBe(
      "2026-12-02, 2026-12-03,",
    );
  });

  it("reads the list off the environment, once each, and none for a value the boot would refuse", () => {
    vi.stubEnv("BUSINESS_HOLIDAYS", "2026-12-02, 2026-12-03 2026-12-02,");
    expect(businessHolidays()).toEqual(["2026-12-02", "2026-12-03"]);
    vi.stubEnv("BUSINESS_HOLIDAYS", "2026-12-02,2026-02-30");
    expect(businessHolidays()).toEqual([]);
    vi.stubEnv("BUSINESS_HOLIDAYS", "");
    expect(businessHolidays()).toEqual([]);
  });
});

describe("hardcoded values", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  async function load(vars: Record<string, string>) {
    process.env = { ...saved, ...BASE };
    delete process.env.CODEFOX_APEX;
    delete process.env.VAPID_SUBJECT;
    Object.assign(process.env, vars);
    return import("@/config/env");
  }

  it("keeps uploads on the production volume and beside the checkout elsewhere", async () => {
    expect((await load({ NODE_ENV: "production" })).proposalsDir()).toBe("/app/uploads");
    vi.resetModules();
    expect((await load({ NODE_ENV: "development" })).proposalsDir()).toBe("./uploads");
  });

  // The last step used to be founders@codefox.ai, so every client's pushes
  // named Codefox as the sender's contact; then a "founders" mailbox on the
  // apex, one company's mailbox name for every install (Corwin).
  it("addresses web push to VAPID_SUBJECT, else this origin", async () => {
    const box = { NODE_ENV: "production", APP_ORIGIN: "https://crm.acme.example" };
    const subject = async (vars: Record<string, string>) => {
      vi.resetModules();
      return (await load({ ...box, ...vars })).vapidSubject();
    };
    expect(await subject({ VAPID_SUBJECT: "mailto:ops@acme.example", CODEFOX_APEX: "acme.example" })).toBe(
      "mailto:ops@acme.example",
    );
    expect(await subject({ CODEFOX_APEX: "acme.example" })).toBe("https://crm.acme.example");
    expect(await subject({})).toBe("https://crm.acme.example");
    // A blank line is unset, as everywhere else in the schema.
    expect(await subject({ VAPID_SUBJECT: "" })).toBe("https://crm.acme.example");
  });

  it("names a retired key on first read and still boots", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env } = await load({ NODE_ENV: "production", SEED_OWNER_PASSWORD: "leftover" });
    expect(env().APP_ORIGIN).toBeDefined();
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("SEED_OWNER_PASSWORD");
    expect(logged).not.toContain("leftover");
  });

  // `foxden config set ACQUISITION_ADAPTER_LINKEDIN_JOBS false` used to be
  // accepted and silent while LinkedIn campaigns kept running. The line is now
  // named at boot; the module's real off switch is DISABLED_MODULES.
  it("names a leftover acquisition switch, which still turns nothing off", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { env, features } = await load({
      NODE_ENV: "production",
      ACQUISITION_V2: "true",
      ACQUISITION_ADAPTER_LINKEDIN_JOBS: "false",
    });
    expect(env().APP_ORIGIN).toBeDefined();
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("ACQUISITION_V2 is retired (hardcoded)");
    expect(logged).toContain("ACQUISITION_ADAPTER_LINKEDIN_JOBS is retired (hardcoded)");
    expect(features.acquisitionAdapter("linkedin_jobs")).toBe(true);
  });
});

describe("a production-shaped env resolves to the configuration production runs", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  // The lines production's .env and compose set for the keys this change
  // touches, with the values they held (research notes §A; compose; defaults).
  // ALLOWED_EMAIL_DOMAINS is the one production did NOT carry: it ran on the
  // shared codefox.ai default until FNC-95 removed it from Fennec, so the line
  // has to be on the box before that deploy or Google stops admitting anyone.
  const before = {
    ...BASE,
    NODE_ENV: "production" as const,
    APP_ORIGIN: "https://crm.codefox.ai",
    GOOGLE_PROVIDER: "google",
    GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "secret",
    ALLOWED_EMAIL_DOMAINS: "codefox.ai",
    MCP_ALLOWED_HOSTS: "crm.codefox.ai",
    // Read again since FNC-95. The value is what `vapidSubject` hardcoded
    // in the meantime, so the push contact does not move.
    VAPID_SUBJECT: "mailto:founders@codefox.ai",
  };
  // What it ran with: compose's PROPOSALS_DIR and MCP_HTTP_PORT, its own
  // VAPID_SUBJECT line and the acquisition defaults.
  const effective = {
    proposalsDir: "/app/uploads",
    vapidSubject: "mailto:founders@codefox.ai",
    adapters: {
      linkedin_jobs: true,
      crm_engagement: true,
    },
  };

  it("with the old lines still present", async () => {
    process.env = { ...saved, ...before, PROPOSALS_DIR: "/app/uploads", MCP_HTTP_PORT: "3100", ACQUISITION_V2: "true" };
    delete process.env.CODEFOX_APEX;
    const m = await import("@/config/env");
    expect(m.env().GOOGLE_PROVIDER).toBe("google");
    expect(m.env().MCP_ALLOWED_HOSTS).toBe("crm.codefox.ai");
    expect(m.proposalsDir()).toBe(effective.proposalsDir);
    expect(m.vapidSubject()).toBe(effective.vapidSubject);
  });

  it("with the killed and inferable lines removed", async () => {
    const { GOOGLE_PROVIDER: _g, MCP_ALLOWED_HOSTS: _h, ...after } = before;
    process.env = { ...saved, ...after };
    for (const k of ["CODEFOX_APEX", "GOOGLE_PROVIDER", "MCP_ALLOWED_HOSTS"]) delete process.env[k];
    const m = await import("@/config/env");

    expect(m.env().GOOGLE_PROVIDER).toBe("google");
    expect(m.features.googleSso()).toBe(true);
    expect(m.features.google()).toBe(true);
    // The Host nginx forwards (`proxy_set_header Host $host`) is still accepted.
    expect(m.env().MCP_ALLOWED_HOSTS!.split(",")).toContain("crm.codefox.ai");
    expect(m.proposalsDir()).toBe(effective.proposalsDir);
    expect(m.vapidSubject()).toBe(effective.vapidSubject);
    for (const [source, on] of Object.entries(effective.adapters)) {
      expect(m.features.acquisitionAdapter(source), source).toBe(on);
    }
    expect(m.features.enabledAcquisitionSources()).toEqual([
      "linkedin_jobs",
      "crm_engagement",
    ]);
  });

  // What `foxden init` writes when no Google client was given (its manifest
  // row is optional): GOOGLE_PROVIDER=google, the fixed row
  // that keeps `mock` off a real box, beside a blank client pair. Fennec has
  // to start on that, with Google off and nothing else.
  it("starts with GOOGLE_PROVIDER=google and no client pair, with every Google feature off", async () => {
    const { GOOGLE_CLIENT_ID: _id, GOOGLE_CLIENT_SECRET: _secret, ...noClient } = before;
    process.env = { ...saved, ...noClient, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" };
    for (const k of ["CODEFOX_APEX", "GOOGLE_SA_KEY_BASE64", "GOOGLE_SIGNIN_ONLY"]) delete process.env[k];
    const m = await import("@/config/env");

    expect(m.env().GOOGLE_PROVIDER).toBe("google");
    expect(m.env().GOOGLE_CLIENT_ID).toBeUndefined();
    expect(m.features.googleSso()).toBe(false);
    expect(m.features.google()).toBe(false);
    expect(m.features.googleEngagement()).toBe(false);
    // Settings draws no Connect Google button on it: that button led to a JSON refusal (FL-25).
    const { googleSettingsRow } = await import("@/modules/settings/integrations");
    expect(googleSettingsRow()).toBe("off");
  });

  it("offers Connect Google only with the client pair, and not when Google is sign-in only", async () => {
    process.env = { ...saved, ...before };
    for (const k of ["CODEFOX_APEX", "GOOGLE_SIGNIN_ONLY"]) delete process.env[k];
    expect((await import("@/modules/settings/integrations")).googleSettingsRow()).toBe("connect");

    vi.resetModules();
    process.env.GOOGLE_SIGNIN_ONLY = "true";
    expect((await import("@/modules/settings/integrations")).googleSettingsRow()).toBe("signInOnly");
  });
});

describe("sign-in domains (FNC-95)", () => {
  const saved = { ...process.env };
  const client = { GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  async function load(vars: Record<string, string>) {
    process.env = { ...saved, ...BASE, NODE_ENV: "production", ...client, ...vars };
    for (const k of ["CODEFOX_APEX", "GOOGLE_PROVIDER", "ALLOWED_EMAIL_DOMAINS"]) {
      if (!(k in vars)) delete process.env[k];
    }
    return import("@/config/env");
  }

  // The shared shape still says codefox.ai. On a client's box that default made
  // every verified @codefox.ai Google account a member of their CRM. Google
  // sign-in stays on: with no domain it admits only the addresses the instance
  // knows, which is how a team on Gmail signs in at all.
  it.each([
    ["unset", {}],
    ["blank", { ALLOWED_EMAIL_DOMAINS: "" }],
    ["only separators", { ALLOWED_EMAIL_DOMAINS: " , " }],
  ])("reads %s as nobody by domain, and keeps Google sign-in on", async (_label, vars) => {
    const m = await load(vars);
    expect(m.allowedEmailDomains()).toEqual([]);
    expect(m.features.googleSso()).toBe(true);
    // The same client still carries the Gmail/Calendar integration.
    expect(m.features.google()).toBe(true);
  });

  it("admits exactly the operator's list", async () => {
    const m = await load({ ALLOWED_EMAIL_DOMAINS: " @Acme.com, acme.co.za " });
    expect(m.allowedEmailDomains()).toEqual(["acme.com", "acme.co.za"]);
    expect(m.ignoredEmailDomains()).toEqual([]);
    expect(m.features.googleSso()).toBe(true);
  });

  // `foxden init` derives the list from the admin's address, so an
  // owner@gmail.com install listed gmail.com: every Gmail account was a member,
  // a colleague, and internal mail.
  it("drops public mail domains even when listed, and keeps a Workspace one", async () => {
    const m = await load({ ALLOWED_EMAIL_DOMAINS: "gmail.com, codefox.ai, Outlook.com" });
    expect(m.allowedEmailDomains()).toEqual(["codefox.ai"]);
    expect(m.ignoredEmailDomains()).toEqual(["gmail.com", "outlook.com"]);
  });
});

/**
 * GOOGLE_PROVIDER=off was the only way to stop Fennec reading mail, and it took
 * Google sign-in with it. Sign-in only parts the two predicates.
 */
describe("GOOGLE_SIGNIN_ONLY", () => {
  const saved = { ...process.env };
  const client = { GOOGLE_CLIENT_ID: "id.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "secret" };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  async function load(vars: Record<string, string>) {
    process.env = { ...saved, ...BASE, NODE_ENV: "production", ...client, ...vars };
    for (const k of ["CODEFOX_APEX", "GOOGLE_PROVIDER", "GOOGLE_SIGNIN_ONLY"]) {
      if (!(k in vars)) delete process.env[k];
    }
    return import("@/config/env");
  }

  it("keeps Google sign-in and turns the Workspace integration off", async () => {
    const m = await load({ GOOGLE_SIGNIN_ONLY: "true" });
    expect(m.features.googleSso()).toBe(true);
    expect(m.features.google()).toBe(false);
  });

  it.each([
    ["unset", {}],
    ["blank", { GOOGLE_SIGNIN_ONLY: "" }],
  ])("changes nothing while %s", async (_label, vars) => {
    const m = await load(vars);
    expect(m.features.googleSignInOnly()).toBe(false);
    expect(m.features.google()).toBe(true);
  });

  it("refuses anything but true or false at startup", () => {
    expect(() => resolveEnv({ ...BASE, GOOGLE_SIGNIN_ONLY: "yes" })).toThrow(/GOOGLE_SIGNIN_ONLY/);
    expect(resolveEnv({ ...BASE, GOOGLE_SIGNIN_ONLY: "true" }).GOOGLE_SIGNIN_ONLY).toBe("true");
  });
});

describe("dialling region", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads the operator's region whatever its case", () => {
    vi.stubEnv("PHONE_REGION", "za");
    expect(phoneRegion()).toBe(PHONE_REGIONS.ZA);
    vi.stubEnv("PHONE_REGION", "us");
    expect(phoneRegion()).toBe(PHONE_REGIONS.US);
  });

  it("falls back to no region on one it does not know", () => {
    vi.stubEnv("PHONE_REGION", "XX");
    expect(phoneRegion()).toBe(PHONE_REGIONS.NONE);
  });
});

// Anselm: a fresh install must not silently be Dubai. The box decides,
// else the instance's own rows (remembered by each settings read), else UTC
// and no region, which the Overview asks an admin to change.
describe("the business clock when the box is silent", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    rememberStoredTimeZone(undefined);
    rememberStoredPhoneRegion(undefined);
  });

  it("is UTC and no region on a fresh install, and says nobody chose", () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "");
    vi.stubEnv("PHONE_REGION", "");
    expect(businessTimeZone()).toBe("UTC");
    expect(phoneRegion()).toBe(PHONE_REGIONS.NONE);
    expect(businessClockChosen()).toEqual({ timeZone: false, phoneRegion: false });
  });

  it("reads the instance's own choice, and the box over it", () => {
    vi.stubEnv("BUSINESS_TIMEZONE", "");
    vi.stubEnv("PHONE_REGION", "");
    rememberStoredTimeZone("Asia/Dubai");
    rememberStoredPhoneRegion("ae");
    expect(businessTimeZone()).toBe("Asia/Dubai");
    expect(phoneRegion()).toBe(PHONE_REGIONS.AE);
    expect(businessClockChosen()).toEqual({ timeZone: true, phoneRegion: true });
    vi.stubEnv("BUSINESS_TIMEZONE", "Africa/Johannesburg");
    vi.stubEnv("PHONE_REGION", "ZA");
    expect(businessTimeZone()).toBe("Africa/Johannesburg");
    expect(phoneRegion()).toBe(PHONE_REGIONS.ZA);
  });

  // The variable is a closed list, so a US or Canadian organisation could not
  // name its own region before US was on it: the boot refused the value.
  it("accepts US at boot", () => {
    expect(resolveEnv({ ...BASE, NODE_ENV: "production", PHONE_REGION: "US" }).PHONE_REGION).toBe("US");
  });

  // A new install copies the example. It used to ship AE, which made a non-UAE book's bare national numbers +971
  // identities, and then NONE, which counts as chosen: the Overview never asked for the dialling region and the
  // business clock could not change it (soft-launch test). The example names no region and no hours, so the
  // first manager picks both on screen, and until then nothing is read as national.
  it("leaves the dialling region and the hours to the screen in the example a new install copies", () => {
    const example = readFileSync(fileURLToPath(new URL("../../.env.example", import.meta.url)), "utf8");
    // Each line is there, blank (the foxden manifest's drift test reads every key a manifest names off the example),
    // and blank is unset.
    expect(/^PHONE_REGION=$/m.test(example)).toBe(true);
    expect(/^BUSINESS_HOURS=$/m.test(example)).toBe(true);
    vi.stubEnv("PHONE_REGION", "");
    rememberStoredPhoneRegion(undefined);
    expect(businessClockChosen().phoneRegion).toBe(false);
    expect(phoneRegion()).toBe(PHONE_REGIONS.NONE);
  });
});

describe("Call with Cape has its own switch", () => {
  const saved = { ...process.env };
  const LINK = { CAPE_FENNEC_SECRET: "cape-fennec-unit-secret-000000000000000", CAPE_ORIGIN: "https://calls.codefox.ai" };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  const load = async (vars: Record<string, string>) => {
    vi.resetModules();
    process.env = { ...saved, ...BASE, ...vars };
    for (const k of ["CAPE_FENNEC_SECRET", "CAPE_ORIGIN", "CAPE_DIAL", "CODEFOX_APEX"]) if (!(k in vars)) delete process.env[k];
    return (await import("@/config/env")).features;
  };

  it("is off with the link on and nothing else said", async () => {
    const features = await load(LINK);
    expect(features.capeLink()).toBe(true);
    expect(features.capeDial()).toBe(false);
  });

  it("is on only with CAPE_DIAL switched on and the link", async () => {
    expect((await load({ ...LINK, CAPE_DIAL: "true" })).capeDial()).toBe(true);
    expect((await load({ CAPE_FENNEC_SECRET: LINK.CAPE_FENNEC_SECRET, CAPE_DIAL: "true" })).capeDial()).toBe(false);
    expect((await load({ ...LINK, CAPE_DIAL: "false" })).capeDial()).toBe(false);
  });

  // Admin draws it as an on/off switch, which writes `1` and clears the key to turn it off.
  it("reads Admin's switch: 1 and on are on, a cleared key is off", async () => {
    expect((await load({ ...LINK, CAPE_DIAL: "1" })).capeDial()).toBe(true);
    expect((await load({ ...LINK, CAPE_DIAL: "on" })).capeDial()).toBe(true);
    expect((await load({ ...LINK, CAPE_DIAL: "" })).capeDial()).toBe(false);
  });

  it("is not switched on by an apex", async () => {
    const features = await load({ CAPE_FENNEC_SECRET: LINK.CAPE_FENNEC_SECRET, CODEFOX_APEX: "codefox.ai" });
    expect(features.capeLink()).toBe(true);
    expect(features.capeDial()).toBe(false);
  });
});

/**
 * The retired AI keys at boot (one LLM gateway only): Fennec reads
 * no vendor key or model, so nothing about them can stop a boot, connected or
 * not. Leftovers are named (`describeAiState`), never read.
 */
describe("Fennec's retired AI keys", () => {
  const KEY = "sk-ant-env-unit-not-a-real-key";
  const ADMIN = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "f".repeat(40) };

  it("boots with any of them, half a set or whole, connected or not, and keeps none of them", () => {
    for (const extra of [
      { ANTHROPIC_API_KEY: KEY },
      { AI_MODEL_BEST: "claude-sonnet-5" },
      { ANTHROPIC_API_KEY: KEY, AI_MODEL_FAST: "a", AI_MODEL_BEST: "b" },
      { AI_TRANSCRIBE_API_KEY: "gsk", AI_TRANSCRIBE_API_URL: "not a url" },
      { ...ADMIN, ANTHROPIC_API_KEY: KEY },
    ]) {
      const parsed = resolveEnv({ ...BASE, ...extra }) as Record<string, unknown>;
      for (const key of Object.keys(extra).filter((k) => !(k in ADMIN))) expect(parsed, key).not.toHaveProperty(key);
    }
  });
});

describe("the call transcription switch at boot (26 Oct 2026: removing the key turned it off unsaid)", () => {
  it("says transcription is off when the switch is unset, and that the old key no longer turns it on", () => {
    const said = transcriptionSwitchWarning(undefined, true);
    expect(said).toContain("Call transcription is off");
    expect(said).toContain("no longer turns it on");
    expect(said).toContain("Set CALL_TRANSCRIPTION=true");
  });
  it("is silent once the switch is set, or without Admin, where there is nothing to transcribe with", () => {
    expect(transcriptionSwitchWarning("true", true)).toBeNull();
    expect(transcriptionSwitchWarning("false", true)).toBeNull();
    expect(transcriptionSwitchWarning(undefined, false)).toBeNull();
  });
});

/**
 * FNC-497: Codefox Admin may manage Fennec's people. Blank is Fennec's own People page, exactly as before; `admin`
 * boots only with Admin connected end to end, and the refusal names every missing line.
 */
describe("PEOPLE_MANAGED_BY", () => {
  const ADMIN = {
    CODEFOX_AUTH_ISSUER: "https://admin.example.test",
    CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
    CODEFOX_AUTH_FEED_SECRET: "f".repeat(40),
    ACCESS_ENFORCEMENT: "enforce",
  };

  it("is fennec when unset or blank, with or without Admin connected", () => {
    expect(resolveEnv({ ...BASE }).PEOPLE_MANAGED_BY).toBe("fennec");
    expect(resolveEnv({ ...BASE, PEOPLE_MANAGED_BY: "" }).PEOPLE_MANAGED_BY).toBe("fennec");
    expect(resolveEnv({ ...BASE, ...ADMIN }).PEOPLE_MANAGED_BY).toBe("fennec");
  });

  it("boots as admin with Admin connected, its origin from the apex too", () => {
    expect(resolveEnv({ ...BASE, ...ADMIN, PEOPLE_MANAGED_BY: "admin" }).PEOPLE_MANAGED_BY).toBe("admin");
    const { CODEFOX_AUTH_ORIGIN: _origin, ...viaApex } = ADMIN;
    expect(resolveEnv({ ...BASE, ...viaApex, CODEFOX_APEX: "example.test", PEOPLE_MANAGED_BY: "admin" }).PEOPLE_MANAGED_BY).toBe("admin");
  });

  it("refuses admin without Admin connected, naming each missing line", () => {
    expect(() => resolveEnv({ ...BASE, PEOPLE_MANAGED_BY: "admin" })).toThrow(
      /PEOPLE_MANAGED_BY=admin needs Codefox Admin connected; set CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN \(or CODEFOX_APEX\), CODEFOX_AUTH_FEED_SECRET, ACCESS_ENFORCEMENT=enforce/,
    );
    expect(() => resolveEnv({ ...BASE, ...ADMIN, ACCESS_ENFORCEMENT: "shadow", PEOPLE_MANAGED_BY: "admin" })).toThrow(
      /set ACCESS_ENFORCEMENT=enforce, or leave it blank/,
    );
    expect(() => resolveEnv({ ...BASE, ...ADMIN, PEOPLE_MANAGED_BY: "Admin" })).toThrow(/PEOPLE_MANAGED_BY/);
  });
});
