import { describe, expect, it } from "vitest";
import { ENV_SCHEMA_KEYS, resolveEnv } from "@/config/env";
import { PLAYGROUND_ALLOWED_KEYS, admitsVisitor, mailsOnlyVisitor, playgroundIssues } from "@/config/playground";

/**
 * The playground's boot rules and its two decisions (config/playground.ts).
 * An install in this mode belongs to one visitor and sets nothing that
 * reaches outward; every refusal here names its variable.
 */

const VISITOR = { org: "pg_usr_01HXYZ1234", email: "visitor@gmail.example" };
const SOUND = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://fennec_app:pw@db:5432/codefox_crm",
  APP_SECRET: "test-secret-at-least-32-characters-long",
  APP_ORIGIN: "https://fennec.cloud.example",
  CODEFOX_AUTH_ISSUER: "https://cloud.example/sso/playground",
  SEED_OWNER_EMAIL: VISITOR.email,
  DISABLED_MODULES: "sequences,acquisition",
  PLAYGROUND_MODE: "on",
  PLAYGROUND_VISITOR_ORG: VISITOR.org,
  PLAYGROUND_VISITOR_EMAIL: VISITOR.email,
};

const boot = (extra: Record<string, string | undefined> = {}) => () => resolveEnv({ ...SOUND, ...extra });

describe("PLAYGROUND_MODE boot rules", () => {
  it("is invisible on every other install, whatever else is set", () => {
    expect(playgroundIssues({ ANTHROPIC_API_KEY: "k", SMTP_URL: "smtp://x" }, ENV_SCHEMA_KEYS)).toEqual([]);
    const { PLAYGROUND_MODE: _off, ...rest } = SOUND;
    expect(() => resolveEnv({ ...rest, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" })).not.toThrow();
  });

  it("boots with the visitor, the issuer and nothing else", () => {
    const env = boot()();
    expect(env.PLAYGROUND_MODE).toBe("on");
    expect(env.PLAYGROUND_VISITOR_ORG).toBe(VISITOR.org);
  });

  it("accepts the one mail key it allows, for the visitor's own address", () => {
    expect(boot({ RESEND_API_KEY: "re_test" })).not.toThrow();
  });

  it("refuses a value other than on", () => {
    expect(() => resolveEnv({ ...SOUND, PLAYGROUND_MODE: "off" })).toThrow(/PLAYGROUND_MODE/);
  });

  for (const key of ["PLAYGROUND_VISITOR_ORG", "PLAYGROUND_VISITOR_EMAIL", "CODEFOX_AUTH_ISSUER", "SEED_OWNER_EMAIL"]) {
    it(`refuses to boot without ${key}, naming it`, () => {
      expect(boot({ [key]: undefined })).toThrow(new RegExp(key));
      expect(boot({ [key]: "" })).toThrow(new RegExp(key));
    });
  }

  it("refuses a workspace id that is not one Cloud's issuer mints", () => {
    expect(boot({ PLAYGROUND_VISITOR_ORG: "org_1" })).toThrow(/PLAYGROUND_VISITOR_ORG/);
  });

  it("refuses an owner who is not the visitor: the visitor is the only manager", () => {
    expect(boot({ SEED_OWNER_EMAIL: "operator@codefox.example" })).toThrow(/SEED_OWNER_EMAIL/);
  });

  it("refuses every key of the schema it has not allowed, so a key added later is refused until someone decides", () => {
    const refused = ENV_SCHEMA_KEYS.filter((k) => !PLAYGROUND_ALLOWED_KEYS.includes(k));
    expect(refused.length).toBeGreaterThan(40);
    for (const key of refused) {
      const issues = playgroundIssues({ ...SOUND, [key]: "x" }, ENV_SCHEMA_KEYS);
      expect(issues.map(([k]) => k), key).toContain(key);
    }
    // The ones that matter most, by name: mail servers, sign-in doors, AI, peers, integrations, the apex.
    for (const key of [
      "SMTP_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ENTRA_CLIENT_ID", "ALLOWED_EMAIL_DOMAINS",
      "LUSHA_API_KEY", "SLACK_BOT_TOKEN", "CLOUDTALK_API_SECRET",
      "WEBSITE_WEBHOOK_SECRET", "CORSAC_API_KEY", "PULSE_ORIGIN", "LIBRARY_ORIGIN", "CODEFOX_APEX",
      "CODEFOX_AUTH_FEED_SECRET", "PEOPLE_MANAGED_BY", "GOOGLE_SA_KEY_BASE64",
    ]) {
      expect(boot({ [key]: "https://x.example" }), key).toThrow(new RegExp(`${key}: PLAYGROUND_MODE=on refuses`));
    }
  });

  it("treats a blank line as unset, like the rest of the environment", () => {
    expect(boot({ SMTP_URL: "", ANTHROPIC_API_KEY: "  " })).not.toThrow();
  });

  it("allows only keys the schema actually reads (a stale entry would silently allow nothing)", () => {
    expect(PLAYGROUND_ALLOWED_KEYS.filter((k) => !ENV_SCHEMA_KEYS.includes(k))).toEqual([]);
  });
});

describe("admitsVisitor", () => {
  it("admits the visitor's own workspace and address, address in any case", () => {
    expect(admitsVisitor(VISITOR, { orgId: VISITOR.org, email: "Visitor@Gmail.example " })).toBe(true);
  });

  it("refuses another visitor's assertion, a right address on another workspace and a right workspace with another address", () => {
    expect(admitsVisitor(VISITOR, { orgId: "pg_usr_OTHER99999", email: "other@gmail.example" })).toBe(false);
    expect(admitsVisitor(VISITOR, { orgId: "pg_usr_OTHER99999", email: VISITOR.email })).toBe(false);
    expect(admitsVisitor(VISITOR, { orgId: VISITOR.org, email: "other@gmail.example" })).toBe(false);
  });

  it("refuses an assertion with no workspace (an instance's, not the playground's)", () => {
    expect(admitsVisitor(VISITOR, { orgId: null, email: VISITOR.email })).toBe(false);
    expect(admitsVisitor(VISITOR, { email: VISITOR.email })).toBe(false);
  });
});

describe("mailsOnlyVisitor", () => {
  it("passes the visitor's own address, bare or named", () => {
    expect(mailsOnlyVisitor(VISITOR.email, VISITOR.email)).toBe(true);
    expect(mailsOnlyVisitor(VISITOR.email, `Visitor <${VISITOR.email.toUpperCase()}>`)).toBe(true);
    expect(mailsOnlyVisitor(VISITOR.email, [VISITOR.email, VISITOR.email])).toBe(true);
  });

  it("refuses anybody else, anywhere in the list, and an empty list", () => {
    expect(mailsOnlyVisitor(VISITOR.email, "lead@velmora.example")).toBe(false);
    expect(mailsOnlyVisitor(VISITOR.email, [VISITOR.email, "lead@velmora.example"])).toBe(false);
    expect(mailsOnlyVisitor(VISITOR.email, [])).toBe(false);
    // A display name that looks like the visitor's address does not make the real address theirs.
    expect(mailsOnlyVisitor(VISITOR.email, `${VISITOR.email} <lead@velmora.example>`)).toBe(false);
    expect(mailsOnlyVisitor(VISITOR.email, `x@y.example,${VISITOR.email}`)).toBe(false);
  });
});
