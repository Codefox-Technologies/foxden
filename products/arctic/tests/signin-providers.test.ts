import { describe, expect, it } from "vitest";
import { signInProviders } from "../lib/signin-providers";

/**
 * The sign-in page must offer exactly what `auth.config.ts` registers. The bug
 * this pins: a box wired to a platform's OIDC provider (no Google client at all)
 * still rendered "Continue with Google", which could only ever fail — there was
 * no way to sign into such a box from the UI.
 */
describe("signInProviders", () => {
  it("offers only the OIDC door on a box that has no Google client", () => {
    expect(signInProviders({ AUTH_OIDC_ID: "a" })).toEqual({ google: false, entra: false, oidc: true, codefox: false, password: false });
  });

  it("offers only Google on a Google-only box", () => {
    expect(signInProviders({ AUTH_GOOGLE_ID: "g" })).toEqual({ google: true, entra: false, oidc: false, codefox: false, password: false });
  });

  it("offers both when both are configured", () => {
    expect(signInProviders({ AUTH_GOOGLE_ID: "g", AUTH_OIDC_ID: "a" })).toEqual({
      google: true,
      entra: false,
      oidc: true,
      codefox: false,
      password: false,
    });
  });

  it("still shows a button with no SSO at all, matching auth.config's fallback", () => {
    expect(signInProviders({})).toEqual({ google: true, entra: false, oidc: false, codefox: false, password: false });
  });

  it("offers only Codefox on a box that signs in through Codefox Auth alone — no dead Google button", () => {
    expect(signInProviders({ CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" })).toEqual({
      google: false,
      entra: false,
      oidc: false,
      codefox: true,
      password: false,
    });
  });

  it("lets Codefox replace Google and OIDC once the issuer is set — the console's grant is the admission decision", () => {
    expect(
      signInProviders({ AUTH_GOOGLE_ID: "g", AUTH_OIDC_ID: "a", CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" }),
    ).toEqual({ google: false, entra: false, oidc: false, codefox: true, password: false });
  });

  it("keeps Google and OIDC beside Codefox only on the literal AUTH_LEGACY_PROVIDERS=keep", () => {
    const both = { AUTH_GOOGLE_ID: "g", CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" };
    expect(signInProviders({ ...both, AUTH_LEGACY_PROVIDERS: " Keep " })).toEqual({
      google: true,
      entra: false,
      oidc: false,
      codefox: true,
      password: false,
    });
    // A typo must not reopen a provider.
    expect(signInProviders({ ...both, AUTH_LEGACY_PROVIDERS: "kept" })).toEqual({
      google: false,
      entra: false,
      oidc: false,
      codefox: true,
      password: false,
    });
  });
});

/**
 * Microsoft opens on the same terms as Google: the client pair is the switch,
 * under Arctic's own spelling (`AUTH_MICROSOFT_*`, the calendar's pair) or the
 * suite's (`ENTRA_CLIENT_*`), and Codefox Auth darks it as it darks Google.
 */
describe("signInProviders: Microsoft", () => {
  it("draws Microsoft from the client pair, in either spelling, with no tenant list", () => {
    const off = { google: false, entra: true, oidc: false, codefox: false, password: false };
    expect(signInProviders({ AUTH_MICROSOFT_ID: "m", AUTH_MICROSOFT_SECRET: "s" })).toEqual(off);
    expect(signInProviders({ ENTRA_CLIENT_ID: "m", ENTRA_CLIENT_SECRET: "s" })).toEqual(off);
  });

  it("stays dark on half a pair", () => {
    expect(signInProviders({ AUTH_MICROSOFT_ID: "m" }).entra).toBe(false);
    expect(signInProviders({ AUTH_MICROSOFT_SECRET: "s", AUTH_MICROSOFT_TENANT: "t" }).entra).toBe(false);
  });

  it("sits beside Google, and both go dark under Codefox Auth unless kept", () => {
    const both = { AUTH_GOOGLE_ID: "g", AUTH_MICROSOFT_ID: "m", AUTH_MICROSOFT_SECRET: "s" };
    expect(signInProviders(both)).toEqual({ google: true, entra: true, oidc: false, codefox: false, password: false });
    const issuer = { ...both, CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" };
    expect(signInProviders(issuer)).toEqual({ google: false, entra: false, oidc: false, codefox: true, password: false });
    expect(signInProviders({ ...issuer, AUTH_LEGACY_PROVIDERS: "keep" }).entra).toBe(true);
  });

  it("keeps the password door on a box that set the pair for the calendar and signs in with passwords", () => {
    const env = {
      DATABASE_URL: "postgres://localhost/arctic",
      AUTH_SECRET: "secret",
      AUTH_MICROSOFT_ID: "m",
      AUTH_MICROSOFT_SECRET: "s",
    };
    expect(signInProviders(env)).toEqual({ google: false, entra: true, oidc: false, codefox: false, password: true });
  });
});

/**
 * The built-in password door's precedence (`passwordConfigured`): automatic means "on exactly when there is no
 * SSO", it never opens without a database and a real secret, `off` always
 * wins, and `on` adds it beside SSO, Codefox Auth included.
 */
describe("signInProviders — password door precedence", () => {
  const READY = { DATABASE_URL: "postgres://localhost/arctic", AUTH_SECRET: "secret" };

  it("is on by default on a box with no SSO, and replaces the Google fallback", () => {
    expect(signInProviders(READY)).toEqual({ google: false, entra: false, oidc: false, codefox: false, password: true });
  });

  it("is off by default wherever any SSO is configured", () => {
    for (const sso of [
      { AUTH_GOOGLE_ID: "g" },
      { AUTH_OIDC_ID: "a" },
      { CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" },
    ]) {
      expect(signInProviders({ ...READY, ...sso }).password).toBe(false);
    }
  });

  it("is added beside SSO, Codefox Auth included, only on an explicit on", () => {
    expect(signInProviders({ ...READY, AUTH_GOOGLE_ID: "g", ARCTIC_PASSWORD_SIGNIN: "on" })).toEqual({
      google: true,
      entra: false,
      oidc: false,
      codefox: false,
      password: true,
    });
    expect(
      signInProviders({ ...READY, CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai", ARCTIC_PASSWORD_SIGNIN: " ON " }),
    ).toEqual({ google: false, entra: false, oidc: false, codefox: true, password: true });
  });

  it("off always wins, falling back to the dormant Google button on a no-SSO box", () => {
    expect(signInProviders({ ...READY, ARCTIC_PASSWORD_SIGNIN: "off" })).toEqual({
      google: true,
      entra: false,
      oidc: false,
      codefox: false,
      password: false,
    });
  });

  it("never opens without a database or a real secret, whatever the switch says", () => {
    expect(signInProviders({ AUTH_SECRET: "s", ARCTIC_PASSWORD_SIGNIN: "on" }).password).toBe(false);
    expect(signInProviders({ DATABASE_URL: "postgres://x", ARCTIC_PASSWORD_SIGNIN: "on" }).password).toBe(false);
    expect(signInProviders({}).password).toBe(false);
  });

  it("stays off under RECALL_AUTH_IMPL=shared, which registers no Credentials provider", () => {
    expect(signInProviders({ ...READY, RECALL_AUTH_IMPL: "shared" }).password).toBe(false);
  });
});
