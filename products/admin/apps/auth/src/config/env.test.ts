import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_IDS, PROVIDERS } from "@/modules/llm/providers";
import { RetiredKeyConflict } from "@codefox/shared/env/retired.ts";
import { deriveSubkey } from "@codefox/shared/env/derive.ts";
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { estateClients } from "@/modules/oidc/clients";
import {
  configuredProviders,
  emailSignInConfig,
  env,
  feedSecretFor,
  feedSecretsFor,
  googleOidcConfig,
  hostedNamesConfig,
  llmGatewayEnabled,
  providerCredentials,
  resetEnvCacheForTests,
  verifyFeedSignature,
} from "./env";

/** The gateway's Anthropic credentials, under the multi-vendor accessor. */
const anthropicGatewayConfig = () => providerCredentials("anthropic");

const VALID = {
  DATABASE_URL: "postgres://auth:auth@localhost:5432/codefox_auth",
  APP_SECRET: "0123456789abcdef0123456789abcdef",
  HOME_ORG_ID: "org_codefox",
};

// NODE_ENV is deliberately absent: nothing here varies it (it has a default,
// and vitest's own "test" value parses fine), and Next's generated
// next-env.d.ts types `process.env.NODE_ENV` as read-only, so assigning to it
// fails `tsc --noEmit` after a build has run.
// The vendor half is derived from the registry, not listed: a hand-kept list
// is the same drift the "reaches every vendor" test below exists to catch, one
// level down — a missed entry leaks that vendor's key into every later test in
// this file, because setEnv only clears what is named here.
const KEYS = [
  "DATABASE_URL",
  "APP_SECRET",
  "APP_ORIGIN",
  "HOME_ORG_ID",
  "BOOTSTRAP_ADMIN_EMAIL",
  "SIGNIN_ALLOWED_DOMAINS",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "CODEFOX_APEX",
  "CODEFOX_SUITE",
  "CODEFOX_BOX_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "AUTH_GOOGLE_CLIENT_ID",
  "AUTH_GOOGLE_CLIENT_SECRET",
  ...["RECALL", "FENNEC", "CORSAC", "PAMPAS", "PULSE", "CAPE", "LIBRARY"].flatMap((app) => [`FEED_SECRET_${app}`, `${app}_ORIGIN`]),
  "ARCTIC_ORIGIN",
  // Every vendor's key, plus the base-URL names — Anthropic's live override
  // and the six retired ones, so a leftover line cannot leak between tests.
  ...PROVIDER_IDS.map((id) => PROVIDERS[id].apiKeyEnvVar),
  ...["ANTHROPIC", "GROQ", "XAI", "GEMINI", "DEEPSEEK", "MOONSHOT", "OPENROUTER"].map((v) => `${v}_BASE_URL`),
  "LLM_GATEWAY_DISABLED",
  "HOSTED_NAMES_DOMAIN",
  "HOSTED_NAMES_DNS_ZONE",
  "GODADDY_PAT",
  "GODADDY_API_KEY",
  "GODADDY_API_SECRET",
  "HOSTED_NAMES_WEEKLY_CAP",
  "HOSTED_NAMES_LIVE_CAP",
  "ADMIN_DEMO_SIGNIN_EMAIL",
  "ADMIN_PLAYGROUND",
];

let saved: Record<string, string | undefined> = {};

function setEnv(vars: Record<string, string | undefined>) {
  for (const key of KEYS) delete process.env[key];
  for (const [k, v] of Object.entries(vars)) {
    if (v !== undefined) process.env[k] = v;
  }
  resetEnvCacheForTests();
}

beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCacheForTests();
});

describe("env fails closed", () => {
  it("parses a complete environment", () => {
    setEnv(VALID);
    const parsed = env();
    expect(parsed.HOME_ORG_ID).toBe("org_codefox");
    expect(parsed.APP_ORIGIN).toBe("http://localhost:3000");
  });

  it("names every missing variable in one readable multi-line error", () => {
    setEnv({});
    let message = "";
    try {
      env();
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("Invalid environment configuration:");
    // One line per problem, so an operator fixes them all in one pass instead
    // of restarting the container once per variable.
    expect(message).toContain("\n  - DATABASE_URL:");
    expect(message).toContain("\n  - APP_SECRET:");
    expect(message).toContain("\n  - HOME_ORG_ID:");
  });

  it("rejects a short APP_SECRET rather than deriving weak keys from it", () => {
    setEnv({ ...VALID, APP_SECRET: "too-short" });
    expect(() => env()).toThrow(/APP_SECRET must be at least 32 characters/);
  });

  it("treats a blank value as unset (attack: empty-secret bypass)", () => {
    // `APP_SECRET=` in a .env file is a *present* variable with a zero-length
    // value. Passing that to an HMAC would derive real-looking keys from an
    // empty secret, and every token in the system would be forgeable by
    // anyone who guessed the derivation string. It must fail validation.
    setEnv({ ...VALID, APP_SECRET: "" });
    expect(() => env()).toThrow(/APP_SECRET/);
  });

  it("attack: a free-mail owner address or sign-in domain refuses to boot, naming the variable", () => {
    // owner@gmail.com made gmail.com the home domain, and every Gmail account console staff.
    setEnv({ ...VALID, BOOTSTRAP_ADMIN_EMAIL: "owner@gmail.com" });
    expect(() => env()).toThrow(/BOOTSTRAP_ADMIN_EMAIL is on gmail\.com, a free-mail domain/);
    setEnv({ ...VALID, SIGNIN_ALLOWED_DOMAINS: "acme.com,outlook.com" });
    expect(() => env()).toThrow(/SIGNIN_ALLOWED_DOMAINS lists outlook\.com, a free-mail domain/);
    setEnv({ ...VALID, BOOTSTRAP_ADMIN_EMAIL: "owner@acme.com", SIGNIN_ALLOWED_DOMAINS: "acme.com" });
    expect(env().BOOTSTRAP_ADMIN_EMAIL).toBe("owner@acme.com");
  });

  it("attack: the demo door's address refuses to boot unless the server says it is a playground", () => {
    setEnv({ ...VALID, ADMIN_DEMO_SIGNIN_EMAIL: "demo@example.com" });
    expect(() => env()).toThrow(/ADMIN_DEMO_SIGNIN_EMAIL.*ADMIN_PLAYGROUND=on/);
    setEnv({ ...VALID, ADMIN_DEMO_SIGNIN_EMAIL: "demo@example.com", ADMIN_PLAYGROUND: "off" });
    expect(() => env()).toThrow(/ADMIN_PLAYGROUND=on/);
    setEnv({ ...VALID, ADMIN_DEMO_SIGNIN_EMAIL: "demo@example.com", ADMIN_PLAYGROUND: " ON " });
    expect(env().ADMIN_DEMO_SIGNIN_EMAIL).toBe("demo@example.com");
    setEnv(VALID);
    expect(env().ADMIN_DEMO_SIGNIN_EMAIL).toBeUndefined();
  });

  it("rejects a DATABASE_URL that is not a URL at all", () => {
    setEnv({ ...VALID, DATABASE_URL: "localhost:5432/codefox_auth" });
    expect(() => env()).toThrow(/DATABASE_URL must be a valid postgres:\/\/ URL/);
  });

  it("rejects a parseable URL with the wrong scheme", () => {
    // `z.string().url()` alone accepts this: `new URL("auth:auth@localhost/db")`
    // parses fine with scheme `auth:`. The message promises postgres, so the
    // check has to actually require it.
    setEnv({ ...VALID, DATABASE_URL: "auth:auth@localhost/codefox_auth" });
    expect(() => env()).toThrow(/DATABASE_URL must be a valid postgres:\/\/ URL/);
  });

  it("accepts both postgres:// and postgresql://", () => {
    setEnv({ ...VALID, DATABASE_URL: "postgresql://auth:auth@db:5432/codefox_auth" });
    expect(env().DATABASE_URL).toContain("postgresql://");
  });

  describe("HOME_ORG_ID shape (attack: home-org id injection)", () => {
    // HOME_ORG_ID decides which org may hold `fennec` — a grant that is total
    // access to Codefox's own CRM, because Fennec has no tenancy columns. A
    // value carrying path segments, quotes, wildcards or whitespace must never
    // reach a comparison or a query, so the shape is checked at the boundary.
    const rejected = [
      "codefox",
      "org_Codefox",
      "org_code fox",
      "org_../../etc/passwd",
      "org_codefox'--",
      "org_%",
      "org_codefox\n",
      "org_",
      "",
    ];
    for (const value of rejected) {
      it(`rejects ${JSON.stringify(value)}`, () => {
        setEnv({ ...VALID, HOME_ORG_ID: value });
        expect(() => env()).toThrow(/HOME_ORG_ID|Invalid environment configuration/);
      });
    }

    it("accepts the shape newId()/orgIdFromSlug() actually produce", () => {
      setEnv({ ...VALID, HOME_ORG_ID: "org_codefox_technologies" });
      expect(env().HOME_ORG_ID).toBe("org_codefox_technologies");
    });
  });

  describe("emailSignInConfig", () => {
    it("is null unless BOTH the key and the from-address are set", () => {
      // Half-configured must read as off, not as on-with-a-hole: a present API
      // key and an absent sender would have the route believe it can mail a
      // credential and then fail per-request at the provider, which presents to
      // a locked-out administrator as "the link never arrives".
      setEnv({ ...VALID });
      expect(emailSignInConfig()).toBeNull();
      setEnv({ ...VALID, RESEND_API_KEY: "re_test" });
      expect(emailSignInConfig()).toBeNull();
      setEnv({ ...VALID, RESEND_FROM_EMAIL: "Codefox <no-reply@codefox.ai>" });
      expect(emailSignInConfig()).toBeNull();
    });

    it("builds the link origin from APP_ORIGIN, never from a request", () => {
      // The URL in the mail IS the credential. Deriving it from a Host header
      // would let anyone who can set one have this console mail a working
      // sign-in link pointing at a host of their choosing.
      setEnv({
        ...VALID,
        APP_ORIGIN: "https://admin.example.com/",
        RESEND_API_KEY: "re_test",
        RESEND_FROM_EMAIL: "Codefox <no-reply@codefox.ai>",
      });
      expect(emailSignInConfig()?.origin).toBe("https://admin.example.com");
    });
  });

  describe("provider credentials", () => {
    it("is null when ANTHROPIC_API_KEY is unset — never throws at boot", () => {
      setEnv({ ...VALID });
      expect(() => env()).not.toThrow();
      expect(anthropicGatewayConfig()).toBeNull();
      expect(llmGatewayEnabled()).toBe(false);
    });

    it("returns the key and a default base URL once the key is set", () => {
      setEnv({ ...VALID, ANTHROPIC_API_KEY: "sk-ant-test" });
      expect(anthropicGatewayConfig()).toEqual({
        apiKey: "sk-ant-test",
        baseUrl: "https://api.anthropic.com",
      });
      expect(llmGatewayEnabled()).toBe(true);
    });

    it("honors ANTHROPIC_BASE_URL and strips a trailing slash", () => {
      setEnv({
        ...VALID,
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_BASE_URL: "https://proxy.internal/",
      });
      expect(anthropicGatewayConfig()?.baseUrl).toBe("https://proxy.internal");
    });

    it("rejects a malformed ANTHROPIC_BASE_URL rather than passing it through", () => {
      setEnv({ ...VALID, ANTHROPIC_API_KEY: "sk-ant-test", ANTHROPIC_BASE_URL: "not-a-url" });
      expect(() => env()).toThrow(/ANTHROPIC_BASE_URL/);
    });

    it("treats a blank ANTHROPIC_API_KEY as unset, not as a present empty key", () => {
      setEnv({ ...VALID, ANTHROPIC_API_KEY: "" });
      expect(anthropicGatewayConfig()).toBeNull();
    });

    it("LLM_GATEWAY_DISABLED is a real kill switch — disables the gateway even with a valid key", () => {
      setEnv({ ...VALID, ANTHROPIC_API_KEY: "sk-ant-test", LLM_GATEWAY_DISABLED: "true" });
      expect(anthropicGatewayConfig()).toBeNull();
      expect(llmGatewayEnabled()).toBe(false);
    });
  });

  it("parses lazily, so importing this module cannot crash `next build`", async () => {
    // The module is already imported at the top of this file with a hostile
    // environment in play for most of the suite; if parsing happened at import
    // time the file would never have run at all. Re-importing with an empty
    // environment pins that explicitly.
    setEnv({});
    const mod = await import("./env");
    expect(typeof mod.env).toBe("function");
  });
});

describe("the gateway is model-agnostic", () => {
  it("is live with any single vendor's key — Anthropic is not special", () => {
    setEnv({ ...VALID, GROQ_API_KEY: "gsk-test" });
    expect(providerCredentials("anthropic")).toBeNull();
    expect(llmGatewayEnabled()).toBe(true);
    expect(configuredProviders()).toEqual(["groq"]);
  });

  it("pins each non-Anthropic vendor's base URL — a leftover override line is ignored", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    setEnv({ ...VALID, DEEPSEEK_API_KEY: "sk-ds", GROQ_API_KEY: "gsk", GROQ_BASE_URL: "https://proxy.internal/" });
    expect(providerCredentials("deepseek")?.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(providerCredentials("groq")?.baseUrl).toBe("https://api.groq.com/openai/v1");
    vi.restoreAllMocks();
  });

  /**
   * `providers.ts` and this schema are two lists that must not drift: a vendor
   * whose key vars were never declared here parses to `undefined` no matter what
   * the operator sets, so it is silently unreachable and every model routed to
   * it is refused. OpenRouter shipped that way — and it is the one vendor whose
   * self-reported cost IS the meter, so its absence also left that spend
   * uncapped. Asserted over the whole registry rather than per vendor, so the
   * seventh entry cannot repeat it.
   */
  it("reaches every vendor in the registry when its key is set", () => {
    for (const id of PROVIDER_IDS) {
      setEnv({ ...VALID, [PROVIDERS[id].apiKeyEnvVar]: "k" });
      expect(providerCredentials(id), `${id} is unreachable`).not.toBeNull();
    }
  });

  it("lists every configured vendor, and only those", () => {
    setEnv({ ...VALID, ANTHROPIC_API_KEY: "sk-ant", GEMINI_API_KEY: "g", MOONSHOT_API_KEY: "m" });
    expect(configuredProviders().sort()).toEqual(["anthropic", "google", "moonshot"]);
  });

  it("the kill switch takes down every vendor at once, not just Anthropic", () => {
    setEnv({
      ...VALID,
      ANTHROPIC_API_KEY: "sk-ant",
      GROQ_API_KEY: "gsk",
      XAI_API_KEY: "xai",
      LLM_GATEWAY_DISABLED: "false",
    });
    expect(configuredProviders()).toEqual([]);
    expect(llmGatewayEnabled()).toBe(false);
  });

  it("reads a pasted key before the vendor's env key, and reaches a vendor with only a pasted key", () => {
    setEnv({ ...VALID, ANTHROPIC_API_KEY: "env-value" });
    const stored = new Map([["anthropic", "pasted-value"], ["groq", "pasted-groq"]]);
    expect(providerCredentials("anthropic", stored)?.apiKey).toBe("pasted-value");
    expect(providerCredentials("groq", stored)?.apiKey).toBe("pasted-groq");
    expect(providerCredentials("anthropic")?.apiKey).toBe("env-value");
    expect(configuredProviders(stored).sort()).toEqual(["anthropic", "groq"]);
  });

  it("the kill switch beats a pasted key too", () => {
    setEnv({ ...VALID, LLM_GATEWAY_DISABLED: "1" });
    const stored = new Map([["groq", "pasted-groq"]]);
    expect(providerCredentials("groq", stored)).toBeNull();
    expect(llmGatewayEnabled(stored)).toBe(false);
  });

  it("returns null for a provider id that names no vendor", () => {
    setEnv({ ...VALID, ANTHROPIC_API_KEY: "sk-ant" });
    expect(providerCredentials("openai")).toBeNull();
  });
});

describe("feed secrets — explicit, derived, and both at once (issue #1009)", () => {
  const BOX_KEY = "a".repeat(64);
  /** Task 2's golden vector: the value a paired Fennec computes from the same box key. */
  const DERIVED_FENNEC = "OVc9p-Ugr7HqHrEUrq-Xr9-NJLyaHjVzl8OSFm_lJa0";
  const EXPLICIT = "explicit-fennec-feed-secret-0123456789";
  const PAYLOAD = "1700000000./api/feed/access-changes?app=fennec";
  /** A box whose suite line lists this console and Fennec. */
  const SUITE = {
    ...VALID,
    CODEFOX_BOX_KEY: BOX_KEY,
    CODEFOX_SUITE: "management,fennec",
    FENNEC_ORIGIN: "https://crm.acme.io",
  };

  it("derives the golden vector from CODEFOX_BOX_KEY, never from APP_SECRET", () => {
    expect(deriveSubkey(BOX_KEY, "feed:fennec")).toBe(DERIVED_FENNEC);
    setEnv({ ...SUITE, APP_SECRET: BOX_KEY });
    expect(feedSecretFor("fennec")).toBe(DERIVED_FENNEC);
    setEnv({ ...SUITE, APP_SECRET: BOX_KEY, CODEFOX_BOX_KEY: "b".repeat(64) });
    expect(feedSecretFor("fennec")).not.toBe(DERIVED_FENNEC);
  });

  it("an explicit FEED_SECRET_FENNEC still authenticates, and is what we sign with", () => {
    setEnv({ ...VALID, FEED_SECRET_FENNEC: EXPLICIT, FENNEC_ORIGIN: "https://crm.acme.io" });
    expect(feedSecretsFor("fennec")).toEqual([EXPLICIT]);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, EXPLICIT))).toBe(true);
  });

  it("the derived secret authenticates when no explicit one is set", () => {
    setEnv(SUITE);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, DERIVED_FENNEC))).toBe(true);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, "wrong-secret-wrong-secret-wrong-secret"))).toBe(false);
    expect(verifyFeedSignature("fennec", PAYLOAD, null)).toBe(false);
  });

  it("while the explicit one is set, the derived one ALSO verifies — products rotate one at a time", () => {
    setEnv({ ...SUITE, FEED_SECRET_FENNEC: EXPLICIT });
    expect(feedSecretsFor("fennec")).toEqual([EXPLICIT, DERIVED_FENNEC]);
    expect(feedSecretFor("fennec")).toBe(EXPLICIT);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, EXPLICIT))).toBe(true);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, DERIVED_FENNEC))).toBe(true);
  });

  it("an apex or a box key alone opens nothing — CODEFOX_SUITE must list both sides", () => {
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io" });
    expect(feedSecretsFor("fennec")).toEqual([]);
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY });
    expect(feedSecretsFor("fennec")).toEqual([]);
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "fennec" });
    expect(feedSecretsFor("fennec")).toEqual([]);
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,fennec" });
    expect(feedSecretsFor("fennec")).toEqual([DERIVED_FENNEC]);
  });

  it("no resolvable origin, no credential — explicit or derived", () => {
    setEnv({ ...VALID, CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,fennec", FEED_SECRET_FENNEC: EXPLICIT });
    expect(feedSecretsFor("fennec")).toEqual([]);
    expect(verifyFeedSignature("fennec", PAYLOAD, signBody(PAYLOAD, EXPLICIT))).toBe(false);
  });

  it("each app's derived secret is its own, and management has none", () => {
    setEnv({
      ...VALID,
      CODEFOX_APEX: "acme.io",
      CODEFOX_BOX_KEY: BOX_KEY,
      CODEFOX_SUITE: "management,recall,fennec,corsac,pampas,pulse",
    });
    expect(verifyFeedSignature("corsac", PAYLOAD, signBody(PAYLOAD, DERIVED_FENNEC))).toBe(false);
    for (const app of ["recall", "corsac", "pampas", "pulse"]) {
      expect(feedSecretFor(app)).toBe(deriveSubkey(BOX_KEY, `feed:${app}`));
    }
    expect(feedSecretsFor("management")).toEqual([]);
    expect(feedSecretsFor("nonsense")).toEqual([]);
  });

  // Stage 10: Cape's call summaries go through the gateway as app `cape`.
  it("cape holds a feed secret of its own, explicit or derived", () => {
    const CAPE = "explicit-cape-feed-secret-0123456789ab";
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", FEED_SECRET_CAPE: CAPE });
    expect(feedSecretsFor("cape")).toEqual([CAPE]);
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,cape" });
    expect(feedSecretFor("cape")).toBe(deriveSubkey(BOX_KEY, "feed:cape"));
    expect(feedSecretFor("cape")).not.toBe(feedSecretFor("fennec"));
  });

  // Library is placed by an apex like every product: a box whose suite lists it and holds a box key pairs it at
  // library.<apex> (secret, mirror probe, invitation, sign-in client), and LIBRARY_ORIGIN, when named, wins.
  it("library: an apex places it, and LIBRARY_ORIGIN wins where named", () => {
    const LIBRARY = "explicit-library-feed-secret-0123456789";
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,library", FEED_SECRET_LIBRARY: LIBRARY });
    expect(env().LIBRARY_ORIGIN).toBe("https://library.acme.io");
    expect(estateClients(env()).find((c) => c.id === "library")?.redirectUris).toEqual(["https://library.acme.io/api/auth/codefox/callback"]);
    expect(feedSecretsFor("library")).toContain(LIBRARY);
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,library" });
    expect(feedSecretFor("library")).toBe(deriveSubkey(BOX_KEY, "feed:library"));
    setEnv({ ...VALID, CODEFOX_APEX: "acme.io", CODEFOX_BOX_KEY: BOX_KEY, CODEFOX_SUITE: "management,library", LIBRARY_ORIGIN: "https://docs.acme.io" });
    expect(estateClients(env()).find((c) => c.id === "library")?.redirectUris).toEqual(["https://docs.acme.io/api/auth/codefox/callback"]);
  });
});

describe("renamed and retired keys", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("an old AUTH_GOOGLE_CLIENT_* pair still configures sign-in", () => {
    setEnv({ ...VALID, AUTH_GOOGLE_CLIENT_ID: "cid", AUTH_GOOGLE_CLIENT_SECRET: "csecret" });
    expect(googleOidcConfig()).toMatchObject({ clientId: "cid", clientSecret: "csecret" });
  });

  it("the new GOOGLE_CLIENT_* names configure sign-in", () => {
    setEnv({ ...VALID, GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" });
    expect(googleOidcConfig()).toMatchObject({ clientId: "cid", clientSecret: "csecret" });
  });

  it("both Google names set and different throws, naming the keys", () => {
    setEnv({ ...VALID, AUTH_GOOGLE_CLIENT_ID: "old", GOOGLE_CLIENT_ID: "new" });
    expect(() => env()).toThrow(RetiredKeyConflict);
    expect(() => env()).toThrow(/AUTH_GOOGLE_CLIENT_ID/);
  });

  it("warns by name, never by value, for each retired line still present", () => {
    setEnv({ ...VALID, ARCTIC_ORIGIN: "https://meet.acme.io", GEMINI_BASE_URL: "https://proxy.internal" });
    env();
    const lines = vi.mocked(console.warn).mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.includes("ARCTIC_ORIGIN") && l.includes("dead"))).toBe(true);
    expect(lines.some((l) => l.includes("GEMINI_BASE_URL") && l.includes("hardcoded"))).toBe(true);
    expect(lines.join("\n")).not.toContain("proxy.internal");
  });

  it("ARCTIC_ORIGIN no longer names Arctic's origin; RECALL_ORIGIN does", () => {
    setEnv({ ...VALID, ARCTIC_ORIGIN: "https://meet.acme.io", RECALL_ORIGIN: "https://recall.acme.io" });
    expect(env().RECALL_ORIGIN).toBe("https://recall.acme.io");
  });
});

describe("hosted names — the domain, the zone and one credential, or none", () => {
  const HOSTED = {
    HOSTED_NAMES_DOMAIN: "hosted.codefox.ai",
    HOSTED_NAMES_DNS_ZONE: "codefox.ai",
    GODADDY_PAT: "gd-pat",
  };
  const CLASSIC = { GODADDY_PAT: undefined, GODADDY_API_KEY: "gd-key", GODADDY_API_SECRET: "gd-secret" };

  it("is off, quietly, when none is set", () => {
    setEnv(VALID);
    expect(hostedNamesConfig()).toBeNull();
  });

  it("is on with a PAT, the sub derived from domain and zone, and caps of 8 a week and 200 at once by default", () => {
    setEnv({ ...VALID, ...HOSTED });
    expect(hostedNamesConfig()).toEqual({
      domain: "hosted.codefox.ai",
      zone: "codefox.ai",
      sub: "hosted",
      credential: { pat: "gd-pat" },
      weeklyCap: 8,
      liveCap: 200,
    });
  });

  it("takes the classic pair as a fallback, and prefers the PAT when both are set", () => {
    setEnv({ ...VALID, ...HOSTED, ...CLASSIC });
    expect(hostedNamesConfig()?.credential).toEqual({ apiKey: "gd-key", apiSecret: "gd-secret" });
    setEnv({ ...VALID, ...HOSTED, ...CLASSIC, GODADDY_PAT: "gd-pat" });
    expect(hostedNamesConfig()?.credential).toEqual({ pat: "gd-pat" });
  });

  it("enables nothing from any partial set (attack: a half-configured writer)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const key of Object.keys(HOSTED)) {
        setEnv({ ...VALID, ...HOSTED, [key]: undefined });
        expect(hostedNamesConfig(), `without ${key}`).toBeNull();
      }
      // A blank line is unset, not a present empty credential; half a classic pair is no credential.
      setEnv({ ...VALID, ...HOSTED, GODADDY_PAT: "" });
      expect(hostedNamesConfig()).toBeNull();
      setEnv({ ...VALID, ...HOSTED, ...CLASSIC, GODADDY_API_SECRET: "" });
      expect(hostedNamesConfig()).toBeNull();
      // A credential alone, with no domain, enables nothing either.
      setEnv({ ...VALID, GODADDY_PAT: "gd-pat" });
      expect(hostedNamesConfig()).toBeNull();
      // The warning names keys, never a value.
      for (const [message] of warn.mock.calls) expect(String(message)).not.toMatch(/gd-key|gd-secret|gd-pat/);
    } finally {
      warn.mockRestore();
    }
  });

  it("is off when the domain is not inside the zone, rather than writing one zone's names through another's API", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_DNS_ZONE: "codefox.io" });
      expect(hostedNamesConfig()).toBeNull();
      setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_DOMAIN: "codefox.ai" });
      expect(hostedNamesConfig()).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it("reads the weekly cap, and 0 pauses new names", () => {
    setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_WEEKLY_CAP: "40" });
    expect(hostedNamesConfig()?.weeklyCap).toBe(40);
    setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_WEEKLY_CAP: "0" });
    expect(hostedNamesConfig()?.weeklyCap).toBe(0);
    setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_LIVE_CAP: "50" });
    expect(hostedNamesConfig()?.liveCap).toBe(50);
  });

  it("refuses a malformed value loudly, like every other key here", () => {
    setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_WEEKLY_CAP: "lots" });
    expect(() => env()).toThrow(/HOSTED_NAMES_WEEKLY_CAP/);
    setEnv({ ...VALID, ...HOSTED, HOSTED_NAMES_DOMAIN: "https://hosted.codefox.ai" });
    expect(() => env()).toThrow(/HOSTED_NAMES_DOMAIN/);
  });
});
