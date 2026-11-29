import { describe, expect, it, vi } from "vitest";
import {
  admissionIssue,
  admissionMode,
  appBase,
  appBaseOr,
  botServiceSecret,
  deploymentMode,
  publicAppUrl,
  signInManagedBy,
  ssoConfigured,
  stackValue,
} from "./deployment";

/**
 * The access-policy half of what CODEFOX_AUTH_ORIGIN used to decide. The cases
 * that matter are the two that publish a box or lock one out, so both are
 * asserted by name rather than left to a truth table.
 */
describe("deploymentMode", () => {
  it("takes ARCTIC_DEPLOYMENT literally when set", () => {
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "managed" })).toBe("managed");
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "selfhost" })).toBe("selfhost");
  });

  it("accepts surrounding whitespace and case (env files are hand-edited)", () => {
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "  Managed \n" })).toBe("managed");
  });

  it("ignores an unrecognised value rather than inventing a third mode", () => {
    // Same fail-safe rule as RECALL_AUTH_IMPL: a typo falls back to the
    // documented default, it does not become its own behaviour.
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "acme" })).toBe("selfhost");
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "acme", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })).toBe(
      "managed"
    );
  });

  it("defaults to selfhost, so an existing install is not failed closed by an image pull", () => {
    expect(deploymentMode({})).toBe("selfhost");
  });

  it("still reads CODEFOX_AUTH_ORIGIN as managed, so Codefox's box needs no env change", () => {
    expect(deploymentMode({ CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })).toBe("managed");
  });

  it("lets an explicit selfhost override the legacy signal", () => {
    // A console-integrated box that genuinely sits behind Basic-Auth can say so.
    expect(
      deploymentMode({ ARCTIC_DEPLOYMENT: "selfhost", CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })
    ).toBe("selfhost");
  });

  it("calls a client box managed WITHOUT any Codefox coupling — the case that motivated this module", () => {
    // The regression this prevents: a managed deployment that sets no console
    // origin used to read as self-host and serve every meeting unauthenticated.
    expect(deploymentMode({ ARCTIC_DEPLOYMENT: "managed", AUTH_OIDC_ID: "abc" })).toBe("managed");
  });
});

describe("ssoConfigured", () => {
  it("is true for either provider, and false for neither", () => {
    expect(ssoConfigured({ AUTH_GOOGLE_ID: "g" })).toBe(true);
    expect(ssoConfigured({ AUTH_OIDC_ID: "a" })).toBe(true);
    expect(ssoConfigured({})).toBe(false);
  });

  it("counts a Codefox Auth issuer as SSO, so a Codefox-only box demands a session", () => {
    expect(ssoConfigured({ CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" })).toBe(true);
    // The access-feed origin is not the issuer: the feed has run on boxes that
    // sign in through Google for months, and must not start demanding a
    // session those boxes cannot mint.
    expect(ssoConfigured({ CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })).toBe(false);
    expect(ssoConfigured({ CODEFOX_AUTH_ISSUER: "   " })).toBe(false);
  });
});

describe("publicAppUrl — APP_URL first, never localhost in production", () => {
  it("uses APP_URL alone", () => {
    expect(publicAppUrl({ APP_URL: "https://meet.example.com/", NODE_ENV: "production" })).toBe(
      "https://meet.example.com",
    );
  });

  it("prefers APP_URL, then the legacy AUTH_URL, then PUBLIC_BASE_URL", () => {
    expect(publicAppUrl({ APP_URL: "https://a.example", AUTH_URL: "https://b.example" })).toBe("https://a.example");
    expect(publicAppUrl({ AUTH_URL: "https://b.example", PUBLIC_BASE_URL: "http://app:3000" })).toBe(
      "https://b.example",
    );
    expect(publicAppUrl({ PUBLIC_BASE_URL: "https://tunnel.example" })).toBe("https://tunnel.example");
  });

  it("throws in production with no URL, and is null (caller's dev fallback) elsewhere", () => {
    expect(() => publicAppUrl({ NODE_ENV: "production", APP_URL: " " })).toThrow(/APP_URL/);
    expect(publicAppUrl({ NODE_ENV: "development" })).toBeNull();
  });
});

describe("appBase: the one public origin every link and origin check reads", () => {
  it("reads the same names in the same order as publicAppUrl", () => {
    for (const env of [
      { APP_URL: "https://a.example/", AUTH_URL: "https://b.example" },
      { AUTH_URL: "https://b.example", PUBLIC_BASE_URL: "http://app:3000" },
      { PUBLIC_BASE_URL: "https://tunnel.example" },
    ]) {
      expect(appBase(env)).toBe(publicAppUrl(env));
    }
  });

  it("wins over the request's own address, which behind the proxy is the container's", () => {
    expect(appBaseOr("http://0.0.0.0:3000/api/x", { AUTH_URL: "https://meet.acme.test" })).toBe("https://meet.acme.test");
  });
});

describe("stackValue — compose literals as production defaults", () => {
  const prod = { NODE_ENV: "production" };

  it("matches docker-compose.yml's app-service literals", () => {
    expect(stackValue("PUBLIC_BASE_URL", prod)).toBe("http://app:3000");
    expect(stackValue("BOT_SERVICE_URL", prod)).toBe("http://bot-service:8787");
    expect(stackValue("BOT_SERVICE_URLS", prod)?.split(",")).toHaveLength(4);
    expect(stackValue("ARCTIC_UPDATER_URL", prod)).toBe("http://updater:9010/cgi-bin");
  });

  it("lets an explicit value win", () => {
    expect(stackValue("PUBLIC_BASE_URL", { ...prod, PUBLIC_BASE_URL: "http://x:1" })).toBe("http://x:1");
  });

  it("defaults nothing outside a running production server (in-memory store, demo mode, next build)", () => {
    expect(stackValue("PUBLIC_BASE_URL", {})).toBeUndefined();
    expect(stackValue("BOT_SERVICE_URLS", { NODE_ENV: "test" })).toBeUndefined();
    expect(stackValue("PUBLIC_BASE_URL", { ...prod, NEXT_PHASE: "phase-production-build" })).toBeUndefined();
  });
});

describe("botServiceSecret", () => {
  it("reads blank as unset, so callers fail closed on one check", () => {
    expect(botServiceSecret({})).toBeUndefined();
    expect(botServiceSecret({ BOT_SERVICE_SECRET: "" })).toBeUndefined();
  });

  it("returns the raw value, untrimmed, because bot-service signs with it", () => {
    expect(botServiceSecret({ BOT_SERVICE_SECRET: "s3cret " })).toBe("s3cret ");
  });
});

describe("admissionMode", () => {
  it("is open when unset, blank or literally open", () => {
    expect(admissionMode({})).toBe("open");
    expect(admissionMode({ ARCTIC_ADMISSION: "  " })).toBe("open");
    expect(admissionMode({ ARCTIC_ADMISSION: "open" })).toBe("open");
  });

  it("is members for members, in any case or spacing", () => {
    expect(admissionMode({ ARCTIC_ADMISSION: "members" })).toBe("members");
    expect(admissionMode({ ARCTIC_ADMISSION: " Members \n" })).toBe("members");
  });

  it("reads an unrecognised value as members, so a typo closes the door", () => {
    expect(admissionMode({ ARCTIC_ADMISSION: "memebrs" })).toBe("members");
    expect(admissionMode({ ARCTIC_ADMISSION: "invite-only" })).toBe("members");
  });
});

describe("admissionIssue", () => {
  const base = { ARCTIC_ADMISSION: "members", DATABASE_URL: "postgres://db/arctic", CODEFOX_AUTH_ISSUER: "https://cloud.test/sso/x" };

  it("has nothing to say about open admission or a sound members box", () => {
    expect(admissionIssue({})).toBeNull();
    expect(admissionIssue(base)).toBeNull();
  });

  it("names an unrecognised value", () => {
    expect(admissionIssue({ ...base, ARCTIC_ADMISSION: "memebrs" })).toMatch(/neither `members` nor `open`/);
  });

  it("warns that members without a database admits only ADMIN_EMAILS", () => {
    expect(admissionIssue({ ...base, DATABASE_URL: "" })).toMatch(/DATABASE_URL/);
  });

  it("warns that an external directory leaves nobody able to join", () => {
    expect(admissionIssue({ ...base, MEMBERSHIP_ADMIN_URL: "https://admin.test" })).toMatch(/MEMBERSHIP_ADMIN_URL/);
  });

  it("says the shared auth stack is ignored, since it would skip the check", () => {
    expect(admissionIssue({ ...base, RECALL_AUTH_IMPL: "shared" })).toMatch(/RECALL_AUTH_IMPL=shared is ignored/);
    expect(admissionIssue({ ...base, RECALL_AUTH_IMPL: "shared", ARCTIC_ADMISSION: "open" })).toBeNull();
  });
});

describe("signInManagedBy", () => {
  it("names who manages sign-in, trimmed", () => {
    expect(signInManagedBy({ ARCTIC_SIGN_IN_MANAGED_BY: "  Foxden Cloud \n" })).toBe("Foxden Cloud");
  });

  it("is blank, so nothing is locked, when unset or blank", () => {
    expect(signInManagedBy({})).toBe("");
    expect(signInManagedBy({ ARCTIC_SIGN_IN_MANAGED_BY: "   " })).toBe("");
  });
});

/**
 * The redirects of the sign-in routes (Codefox callback, password forms, suite
 * sign-out). Without a base path they must stay exactly `new URL(path, base)`;
 * under one (the playground's /meet), `new URL` would drop the prefix.
 */
describe("appUrl", () => {
  it("is new URL(path, APP_URL or the request origin) without a base path", async () => {
    const { appUrl } = await import("./deployment");
    const env = { APP_URL: "https://meet.example.com/" };
    expect(appUrl("/signin?error=x", "http://app:3000/api/auth/codefox/callback", env).href).toBe(
      "https://meet.example.com/signin?error=x",
    );
    expect(appUrl("/", "https://h.example/api/x", {}).href).toBe("https://h.example/");
  });

  it("puts the base path on once under NEXT_PUBLIC_BASE_PATH", async () => {
    vi.stubEnv("NEXT_PUBLIC_BASE_PATH", "/meet");
    vi.resetModules();
    try {
      const { appUrl, appBaseOr } = await import("./deployment");
      const env = { APP_URL: "https://cloud.example/meet" };
      expect(appUrl("/signin", "http://app:3000/meet/api/x", env).href).toBe("https://cloud.example/meet/signin");
      // A return path that already carries the prefix is not prefixed twice.
      expect(appUrl("/meet/m/a-1", "http://app:3000/meet/api/x", env).href).toBe("https://cloud.example/meet/m/a-1");
      // No APP_URL: the request's origin, with the prefix the app is served under.
      expect(appBaseOr("https://cloud.example/meet/api/x", {})).toBe("https://cloud.example/meet");
      expect(appUrl("/signin", "https://cloud.example/meet/api/x", {}).href).toBe("https://cloud.example/meet/signin");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
