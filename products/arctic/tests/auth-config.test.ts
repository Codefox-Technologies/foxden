import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `authorized` alone stands between a request with no session and every recording on a managed box. The config
 * object is built at import, so each case imports it again.
 */
async function providerIds(env: Record<string, string | undefined>) {
  vi.resetModules();
  const prev = { ...process.env };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  try {
    const config = (await import("../auth.config")).default;
    return config.providers.map((p) => (typeof p === "function" ? p({}) : p)).map((p) => (p as { id: string }).id);
  } finally {
    process.env = prev;
  }
}

/** A refusal reads as `false`; its exact shape is `authorizeRaw`'s below. */
async function authorize(env: Record<string, string | undefined>, path = "/") {
  const res = await authorizeRaw(env, path);
  if (!(res instanceof Response)) return res;
  const location = res.headers.get("location");
  return res.status === 401 || (location !== null && new URL(location).pathname === "/signin") ? false : res;
}

async function authorizeRaw(env: Record<string, string | undefined>, path = "/") {
  vi.resetModules();
  const prev = { ...process.env };
  Object.assign(process.env, env);
  // So a developer's own .env cannot turn a "no SSO" case into a configured one.
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  try {
    const config = (await import("../auth.config")).default;
    return config.callbacks!.authorized!({
      auth: null,
      request: { nextUrl: new URL(`https://meet.example${path}`) },
    } as never);
  } finally {
    process.env = prev;
  }
}

const NO_SSO = {
  AUTH_GOOGLE_ID: undefined,
  AUTH_OIDC_ID: undefined,
  AUTH_MICROSOFT_ID: undefined,
  AUTH_MICROSOFT_SECRET: undefined,
  ENTRA_CLIENT_ID: undefined,
  ENTRA_CLIENT_SECRET: undefined,
  CODEFOX_AUTH_ISSUER: undefined,
  AUTH_LEGACY_PROVIDERS: undefined,
  // The password door opens by default on a box with a database and a secret, which a developer or CI may have.
  ARCTIC_PASSWORD_SIGNIN: undefined,
  DATABASE_URL: undefined,
};

const PASSWORD_ONLY = {
  ...NO_SSO,
  ARCTIC_DEPLOYMENT: "selfhost",
  DATABASE_URL: "postgres://localhost/arctic",
  AUTH_SECRET: "s".repeat(32),
};

describe("authorized — built-in password sign-in", () => {
  it("demands a session on a self-host box once the password door is on", async () => {
    await expect(authorize(PASSWORD_ONLY, "/meetings")).resolves.toBe(false);
    await expect(authorize(PASSWORD_ONLY, "/api/webhooks/bot")).resolves.toBe(true);
  });

  it("stays open behind Basic-Auth when the operator switches the door off", async () => {
    await expect(authorize({ ...PASSWORD_ONLY, ARCTIC_PASSWORD_SIGNIN: "off" }, "/meetings")).resolves.toBe(true);
  });

  it("lets a managed box with only the password door serve signed-in people", async () => {
    const env = { ...PASSWORD_ONLY, ARCTIC_DEPLOYMENT: "managed" };
    await expect(authorize(env, "/api/webhooks/bot")).resolves.toBe(true);
    await expect(authorize(env, "/meetings")).resolves.toBe(false);
  });

  it("registers no Edge provider for it (auth.ts adds Credentials), and no Google fallback either", async () => {
    await expect(providerIds(PASSWORD_ONLY)).resolves.toEqual([]);
  });
});

afterEach(() => vi.resetModules());

describe("authorized — unconfigured SSO", () => {
  it("lets a self-host box through: its nginx Basic-Auth is the real gate", async () => {
    await expect(authorize({ ...NO_SSO, ARCTIC_DEPLOYMENT: "selfhost" })).resolves.toBe(true);
  });

  it("REFUSES a managed box — no external gate exists, so open would mean public", async () => {
    await expect(authorize({ ...NO_SSO, ARCTIC_DEPLOYMENT: "managed" })).resolves.toBe(false);
  });

  it("refuses a managed box that has no Codefox coupling at all", async () => {
    // A managed box with no CODEFOX_AUTH_ORIGIN must not read as self-host and serve every meeting without a
    // sign-in.
    await expect(
      authorize({ ...NO_SSO, ARCTIC_DEPLOYMENT: "managed", CODEFOX_AUTH_ORIGIN: undefined })
    ).resolves.toBe(false);
  });

  it("keeps refusing a console-integrated box with no ARCTIC_DEPLOYMENT set", async () => {
    await expect(
      authorize({ ...NO_SSO, ARCTIC_DEPLOYMENT: undefined, CODEFOX_AUTH_ORIGIN: "https://admin.example.com" })
    ).resolves.toBe(false);
  });

  it("refuses a managed box on the webhook path too", async () => {
    // The webhook exemption is below the SSO check, so an unconfigured managed box refuses everything. Changing
    // that order must be deliberate.
    await expect(
      authorize({ ...NO_SSO, ARCTIC_DEPLOYMENT: "managed" }, "/api/webhooks/bot")
    ).resolves.toBe(false);
  });
});

describe("authorized — SSO configured", () => {
  it("exempts signed webhooks from the session check", async () => {
    await expect(authorize({ AUTH_GOOGLE_ID: "g" }, "/api/webhooks/bot")).resolves.toBe(true);
  });

  it("requires a session everywhere else", async () => {
    await expect(authorize({ AUTH_GOOGLE_ID: "g" }, "/meetings")).resolves.toBe(false);
  });

  it("treats an OIDC-only install as configured", async () => {
    await expect(authorize({ ...NO_SSO, AUTH_OIDC_ID: "a" }, "/api/webhooks/bot")).resolves.toBe(true);
  });

  it("treats a Microsoft-only install as configured, as a Google-only one is", async () => {
    const env = { ...NO_SSO, ARCTIC_DEPLOYMENT: "managed", AUTH_MICROSOFT_ID: "m", AUTH_MICROSOFT_SECRET: "s" };
    await expect(authorize(env, "/meetings")).resolves.toBe(false);
    await expect(authorize(env, "/api/webhooks/bot")).resolves.toBe(true);
  });

  it("treats a Codefox-Auth-only install as configured: a session is demanded, none is synthesized", async () => {
    const env = { ...NO_SSO, CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" };
    await expect(authorize(env, "/meetings")).resolves.toBe(false);
    await expect(authorize(env, "/api/webhooks/bot")).resolves.toBe(true);
  });
});

// A signed-out page's polling must not start a new sign-in over the visitor's own, and a deep link must keep
// its path.
describe("authorized: what a request with no session gets", () => {
  const CODEFOX = { ...NO_SSO, CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai", APP_URL: "https://meet.example" };

  it("answers an API request with a 401 in JSON, never a redirect into a sign-in", async () => {
    const res = (await authorizeRaw(CODEFOX, "/api/meetings?limit=20")) as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  it("sends a page to /signin with the path it asked for as a same-origin callbackUrl", async () => {
    const res = (await authorizeRaw(CODEFOX, "/settings/notifications?tab=email&_rsc=abc")) as Response;
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://meet.example/signin");
    expect(location.searchParams.get("callbackUrl")).toBe("/settings/notifications?tab=email");
  });
});

describe("providers — only what the box is configured for", () => {
  // With Google drawn as the only button, nobody could sign in on an OIDC-only install.
  it("registers the OIDC door alone when only it is configured", async () => {
    await expect(providerIds({ ...NO_SSO, AUTH_OIDC_ID: "a" })).resolves.toEqual(["oidc"]);
  });

  it("registers Google alone when only Google is configured", async () => {
    await expect(providerIds({ ...NO_SSO, AUTH_GOOGLE_ID: "g" })).resolves.toEqual(["google"]);
  });

  it("registers both when both are configured", async () => {
    await expect(
      providerIds({ AUTH_GOOGLE_ID: "g", AUTH_OIDC_ID: "a" })
    ).resolves.toEqual(["google", "oidc"]);
  });

  it("registers no Auth.js provider for Microsoft: its leg is its own routes, and no Google fallback is drawn", async () => {
    await expect(providerIds({ ...NO_SSO, AUTH_MICROSOFT_ID: "m", AUTH_MICROSOFT_SECRET: "s" })).resolves.toEqual([]);
  });

  it("falls back to Google with no SSO at all, so the dormant path is unchanged", async () => {
    await expect(providerIds({ ...NO_SSO })).resolves.toEqual(["google"]);
  });

  it("registers NO provider on a Codefox-Auth box — the leg is its own routes, and Google must not be a back door", async () => {
    // The Google client may be set for the calendar, but there is no /api/auth/signin/google while the console is
    // the directory.
    await expect(
      providerIds({ ...NO_SSO, AUTH_GOOGLE_ID: "g", CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" })
    ).resolves.toEqual([]);
  });

  it("keeps Google registered beside Codefox only under AUTH_LEGACY_PROVIDERS=keep (staged cutover)", async () => {
    await expect(
      providerIds({
        ...NO_SSO,
        AUTH_GOOGLE_ID: "g",
        CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai",
        AUTH_LEGACY_PROVIDERS: "keep",
      })
    ).resolves.toEqual(["google"]);
  });
});

describe("the OIDC door", () => {
  // The id fixes the callback the client registers. PKCE, state and nonce are all checked.
  it("is a standard OIDC provider with id oidc, read from AUTH_OIDC_*", async () => {
    const { oidcProvider } = await import("../auth.config");
    const provider = oidcProvider({
      AUTH_OIDC_ID: " acme-meet ",
      AUTH_OIDC_SECRET: "s3cret",
      AUTH_OIDC_ISSUER: "https://id.acme.ai",
    });
    expect(provider).toMatchObject({
      id: "oidc",
      type: "oidc",
      issuer: "https://id.acme.ai",
      clientId: "acme-meet",
      clientSecret: "s3cret",
    });
    expect(provider.checks).toEqual(expect.arrayContaining(["pkce", "state", "nonce"]));
    expect(String(provider.authorization && (provider.authorization as { params: { scope: string } }).params.scope))
      .toBe("openid profile email");
  });
});

describe("an external directory caps a session at a day from sign-in", () => {
  // Auth.js re-issues the cookie on every request, so the cap must count from sign-in.
  async function gate(env: Record<string, string | undefined>, authedAt: unknown) {
    vi.resetModules();
    const prev = { ...process.env };
    Object.assign(process.env, env);
    try {
      const config = (await import("../auth.config")).default;
      const cookies = [{ name: "__Secure-authjs.session-token", value: "x" }];
      return config.callbacks!.authorized!({
        auth: { user: { email: "a@acme.com" }, expires: "", authedAt },
        request: {
          nextUrl: new URL("https://meet.example/meetings"),
          cookies: { get: () => undefined, getAll: () => cookies },
        },
      } as never);
    } finally {
      process.env = prev;
    }
  }

  const DIRECTORY = { AUTH_OIDC_ID: "acme-meet", MEMBERSHIP_ADMIN_URL: "https://acme.ai/admin/users" };
  const HOUR = 60 * 60 * 1000;

  it("keeps a session signed in an hour ago", async () => {
    await expect(gate(DIRECTORY, Date.now() - HOUR)).resolves.toBe(true);
  });

  it("ends a session signed in more than a day ago, however recently it was used", async () => {
    const res = (await gate(DIRECTORY, Date.now() - 25 * HOUR)) as Response;
    expect(res).toBeInstanceOf(Response);
    expect(res.headers.get("location")).toBe("https://meet.example/signin");
    expect(res.headers.get("set-cookie") ?? "").toContain("authjs.session-token=;");
    // A browser ignores a `__Secure-` cookie cleared without `Secure`.
    expect(res.headers.get("set-cookie") ?? "").toMatch(/;\s*Secure/i);
  });

  it("sends an ended session to the public origin, not the container's address behind the proxy", async () => {
    vi.resetModules();
    const prev = { ...process.env };
    Object.assign(process.env, DIRECTORY, { APP_URL: "https://meet.acme.test" });
    try {
      const config = (await import("../auth.config")).default;
      const res = (await config.callbacks!.authorized!({
        auth: { user: { email: "a@acme.com" }, expires: "", authedAt: Date.now() - 25 * HOUR },
        request: {
          nextUrl: new URL("http://0.0.0.0:3000/meetings"),
          cookies: { get: () => undefined, getAll: () => [] },
        },
      } as never)) as Response;
      expect(res.headers.get("location")).toBe("https://meet.acme.test/signin");
    } finally {
      process.env = prev;
    }
  });

  it("ends a session with no sign-in time rather than letting it live forever", async () => {
    expect(await gate(DIRECTORY, undefined)).toBeInstanceOf(Response);
  });

  it("leaves a box without an external directory on Auth.js's own session length", async () => {
    await expect(gate({ AUTH_OIDC_ID: "acme-meet", MEMBERSHIP_ADMIN_URL: "" }, Date.now() - 25 * HOUR)).resolves.toBe(
      true,
    );
  });

  it("stamps a day, not thirty, on the cookie the middleware re-issues", async () => {
    vi.resetModules();
    const prev = { ...process.env };
    Object.assign(process.env, DIRECTORY);
    try {
      const config = (await import("../auth.config")).default;
      expect(config.session?.maxAge).toBe(24 * 60 * 60);
    } finally {
      process.env = prev;
    }
  });
});
