import { describe, expect, it } from "vitest";
import { adminPeopleUrl, aiStateLines, backstageOpen, entraConfig, loadEnv, parseEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  BASE_URL: "https://forms.example.com",
  ORG_NAME: "Codefox",
  EMAIL_BACKEND: "none",
  ALLOWED_EMAIL_DOMAINS: "example.com",
};

describe("sign-in domains", () => {
  it("refuses to boot without ALLOWED_EMAIL_DOMAINS, naming it: there is no codefox.ai default any more", () => {
    const { ALLOWED_EMAIL_DOMAINS: _unset, ...rest } = base;
    expect(() => parseEnv(rest)).toThrow(/ALLOWED_EMAIL_DOMAINS is unset/);
  });
});

describe("Microsoft sign-in", () => {
  it("opens on the client pair alone, as Google's does, refuses half a pair, and pins the callback", () => {
    expect(entraConfig(parseEnv(base))).toBeNull();
    expect(() => parseEnv({ ...base, ENTRA_CLIENT_ID: "id" })).toThrow(/ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET must be set together/);
    expect(entraConfig(parseEnv({ ...base, ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "sec" }))).toEqual({
      clientId: "id",
      clientSecret: "sec",
      allowedTenants: [],
      redirectUri: "https://forms.example.com/api/auth/microsoft/callback",
    });
  });
});

/**
 * The e2e backstage (POST /api/dev/api-key) mints a readwrite key with no session. EMAIL_BACKEND defaults to none on a
 * real install, so that alone must never open it.
 */
describe("backstageOpen", () => {
  it("stays shut at the default EMAIL_BACKEND with no opt-in", () => {
    const defaulted = { ...base, EMAIL_BACKEND: undefined };
    expect(parseEnv(defaulted).EMAIL_BACKEND).toBe("none");
    expect(backstageOpen(parseEnv(defaulted))).toBe(false);
  });
  it("opens only with E2E_BACKSTAGE=1 and EMAIL_BACKEND=none", () => {
    expect(backstageOpen(parseEnv({ ...base, E2E_BACKSTAGE: "1" }))).toBe(true);
    expect(backstageOpen(parseEnv({ ...base, E2E_BACKSTAGE: "0" }))).toBe(false);
    expect(backstageOpen({ E2E_BACKSTAGE: "1", EMAIL_BACKEND: "resend" })).toBe(false);
  });
});

describe("env", () => {
  it("rejects a short APP_SECRET", () => {
    expect(() => parseEnv({ ...base, APP_SECRET: "short" })).toThrow(/APP_SECRET/);
  });
  it("refuses the documented placeholder secret outside development", () => {
    expect(() => parseEnv({ ...base, APP_SECRET: "change-me-to-at-least-32-random-characters", NODE_ENV: "production" })).toThrow(/placeholder/);
  });
  it("requires SMTP_URL when EMAIL_BACKEND=smtp", () => {
    expect(() => parseEnv({ ...base, EMAIL_BACKEND: "smtp" })).toThrow(/SMTP_URL/);
  });
  describe("AI keys: Admin's gateway, or off", () => {
    const gateway = { CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "f".repeat(32) };
    const leftover = { ANTHROPIC_API_KEY: "sk-ant-test-own-key", AI_MODEL_FAST: "claude-haiku-4-5", AI_MODEL_BEST: "claude-sonnet-5" };

    it("without leftovers: boots, with nothing to say, and the state line says off or gateway", () => {
      expect(loadEnv(base).warnings).toEqual([]);
      expect(aiStateLines(parseEnv(base))).toEqual([expect.stringMatching(/^Chat: off\./)]);
      expect(aiStateLines(parseEnv({ ...base, ...gateway }))).toEqual(["Chat: through Codefox Admin's gateway, which chooses the model"]);
    });

    it("a leftover key boots, connected or not, is never parsed, and is named by the warnings, never its value", () => {
      for (const extra of [{}, gateway]) {
        const { env, warnings } = loadEnv({ ...base, ...extra, ...leftover, AI_API_KEY: "sk-proj-x", AI_PROVIDER: "openai" });
        for (const key of [...Object.keys(leftover), "AI_API_KEY", "AI_PROVIDER"]) {
          expect(env).not.toHaveProperty(key);
          expect(warnings).toContain(`${key} is retired (dead) — remove the line from .env`);
        }
        expect(warnings.join()).not.toContain("sk-ant-test-own-key");
      }
    });

    it("the old PAMPAS_AI_MODEL and OPENROUTER_* lines are dead too: named, never carried to a model", () => {
      const { env, warnings } = loadEnv({ ...base, PAMPAS_AI_MODEL: "claude-x", OPENROUTER_API_KEY: "sk-or-x", OPENROUTER_MODEL: "some/model" });
      for (const key of ["PAMPAS_AI_MODEL", "OPENROUTER_API_KEY", "OPENROUTER_MODEL", "AI_MODEL_FAST", "AI_MODEL_BEST"]) expect(env).not.toHaveProperty(key);
      expect(warnings).toEqual(expect.arrayContaining([
        "PAMPAS_AI_MODEL is retired (dead) — remove the line from .env",
        "OPENROUTER_API_KEY is retired (dead) — remove the line from .env",
      ]));
    });
  });
  it("the Admin gateway pair is still both-or-neither", () => {
    expect(() => parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })).toThrow(/CODEFOX_AUTH_FEED_SECRET/);
    const ok = parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: "https://admin.example.com", CODEFOX_AUTH_FEED_SECRET: "f".repeat(32) });
    expect(ok.CODEFOX_AUTH_ORIGIN).toBe("https://admin.example.com");
  });
  it("captcha vars are all-or-none", () => {
    expect(() => parseEnv({ ...base, CAPTCHA_PROVIDER: "turnstile" })).toThrow(/CAPTCHA/);
    expect(() => parseEnv({ ...base, CAPTCHA_SITE_KEY: "sk", CAPTCHA_SECRET: "sec" })).toThrow(/CAPTCHA/);
    const ok = parseEnv({ ...base, CAPTCHA_PROVIDER: "hcaptcha", CAPTCHA_SITE_KEY: "sk", CAPTCHA_SECRET: "sec" });
    expect(ok.CAPTCHA_PROVIDER).toBe("hcaptcha");
    expect(parseEnv(base).CAPTCHA_PROVIDER).toBeUndefined();
  });
});

describe("PEOPLE_MANAGED_BY", () => {
  const admin = {
    CODEFOX_AUTH_ISSUER: "https://admin.example.com",
    CODEFOX_AUTH_ORIGIN: "https://admin.example.com",
    CODEFOX_AUTH_FEED_SECRET: "f".repeat(32),
    ACCESS_ENFORCEMENT: "enforce",
  };

  it("blank is pampas, with Admin connected or not, and names no Admin page", () => {
    expect(parseEnv(base).PEOPLE_MANAGED_BY).toBe("pampas");
    expect(parseEnv({ ...base, PEOPLE_MANAGED_BY: "" }).PEOPLE_MANAGED_BY).toBe("pampas");
    expect(adminPeopleUrl(parseEnv({ ...base, ...admin }))).toBeNull();
  });
  it("admin with Admin connected and enforcing boots, and points at Admin's People page", () => {
    const e = parseEnv({ ...base, ...admin, PEOPLE_MANAGED_BY: "admin" });
    expect(e.PEOPLE_MANAGED_BY).toBe("admin");
    expect(adminPeopleUrl(e)).toBe("https://admin.example.com/people");
  });
  it("admin without Admin connected, or in shadow, refuses at boot", () => {
    expect(() => parseEnv({ ...base, PEOPLE_MANAGED_BY: "admin" })).toThrow(
      /PEOPLE_MANAGED_BY=admin needs Codefox Admin connected; set CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN \(or CODEFOX_APEX\), CODEFOX_AUTH_FEED_SECRET, ACCESS_ENFORCEMENT=enforce/,
    );
    expect(() => parseEnv({ ...base, ...admin, ACCESS_ENFORCEMENT: "shadow", PEOPLE_MANAGED_BY: "admin" })).toThrow(
      /ACCESS_ENFORCEMENT=enforce/,
    );
    expect(() => parseEnv({ ...base, ...admin, PEOPLE_MANAGED_BY: "fennec" })).toThrow(/PEOPLE_MANAGED_BY/);
  });
});
