import { describe, expect, it, vi } from "vitest";
import type { EntraClaims } from "@codefox/shared/auth/entra.ts";
import type { AppUser } from "./tenancy";

vi.mock("server-only", () => ({}));
// `admitIdentity` reaches the database through lib/tenancy; the flow takes it as a dep.
vi.mock("@/lib/admission", () => ({ admitIdentity: vi.fn() }));
vi.mock("@/lib/people-fold", () => ({ foldSignInRoleFromAdmin: vi.fn() }));
vi.mock("@/lib/access", () => ({ reportIdentityLink: vi.fn() }));

import { completeMicrosoftCallback, microsoftSignIn, type MicrosoftCallbackDeps } from "./microsoft-sso";

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-8888-7777-6666-555555555555";

const USER: AppUser = { id: "usr_1", email: "alice@acme.com", name: "Alice", image: null, orgId: "org_acme_com", role: "member" };

const claims = (over: Partial<EntraClaims> = {}): EntraClaims => ({
  iss: `https://login.microsoftonline.com/${over.tid ?? TENANT}/v2.0`,
  tid: TENANT,
  oid: "oid_alice",
  email: "alice@acme.com",
  name: "Alice",
  xms_edov: true,
  ...over,
});

const PAIR = { AUTH_MICROSOFT_ID: "client", AUTH_MICROSOFT_SECRET: "secret", APP_URL: "https://meet.acme.com" };

function deps(env: Record<string, string>, over: Partial<MicrosoftCallbackDeps> = {}, token = claims()): MicrosoftCallbackDeps {
  return {
    setup: microsoftSignIn(env),
    exchange: vi.fn(async () => ({ ok: true as const, claims: token })),
    domainAllowed: () => false,
    admit: vi.fn(async () => ({ ok: true as const, user: USER })),
    reportIdentityLink: vi.fn(async () => {}),
    mint: vi.fn(async () => ({ name: "authjs.session-token", value: "jwe", options: {} as never })),
    ...over,
  };
}

const STORED = { state: "st", verifier: "v", nonce: "n" };
const input = (query = "code=c&state=st", returnTo?: string) => ({ params: new URLSearchParams(query), stored: STORED, returnTo });

describe("microsoftSignIn", () => {
  it("is off without the pair or APP_URL, and under Codefox Auth", () => {
    expect(microsoftSignIn({ APP_URL: "https://meet.acme.com" })).toBeNull();
    expect(microsoftSignIn({ AUTH_MICROSOFT_ID: "c", AUTH_MICROSOFT_SECRET: "s" })).toBeNull();
    expect(microsoftSignIn({ ...PAIR, CODEFOX_AUTH_ISSUER: "https://auth.codefox.ai" })).toBeNull();
  });

  it("registers the callback under APP_URL and pins the authority to AUTH_MICROSOFT_TENANT without listing it", () => {
    const setup = microsoftSignIn({ ...PAIR, AUTH_MICROSOFT_TENANT: TENANT })!;
    expect(setup.config.redirectUri).toBe("https://meet.acme.com/api/auth/microsoft/callback");
    expect(setup.config.allowedTenants).toEqual([TENANT]);
    expect(setup.listedTenants).toEqual([]);
    expect(microsoftSignIn({ ...PAIR, AUTH_MICROSOFT_TENANT: "organizations" })!.config.allowedTenants).toEqual([]);
  });
});

describe("completeMicrosoftCallback", () => {
  it("tells Admin which Arctic user the Microsoft identity is, by its oid, as the Google leg does by its sub", async () => {
    const d = deps(PAIR, {
      domainAllowed: () => true,
      admit: vi.fn(async (_identity, reportLink) => {
        await reportLink(USER.id);
        return { ok: true as const, user: USER };
      }),
    });
    expect((await completeMicrosoftCallback(input(), d)).ok).toBe(true);
    expect(d.reportIdentityLink).toHaveBeenCalledWith("oid_alice", USER.id);
  });

  it("admits a verified account whose domain Arctic allows, as a Google one, and lands on the return path", async () => {
    const d = deps(PAIR, { domainAllowed: () => true });
    const result = await completeMicrosoftCallback(input(undefined, "/meetings/1"), d);
    expect(result).toMatchObject({ ok: true, redirectTo: "/meetings/1" });
    expect(d.admit).toHaveBeenCalledWith({ email: "alice@acme.com", name: "Alice", image: null }, expect.any(Function));
  });

  it("refuses a domain Arctic does not allow when no tenant list admits it (never wholesale)", async () => {
    const d = deps(PAIR);
    await expect(completeMicrosoftCallback(input(), d)).resolves.toEqual({ ok: false, error: "AccessDenied" });
    expect(d.admit).not.toHaveBeenCalled();
  });

  it("lets a tenant on ENTRA_ALLOWED_TENANTS admit its members outright, but not the pinned tenant", async () => {
    const listed = deps({ ...PAIR, ENTRA_ALLOWED_TENANTS: TENANT });
    await expect(completeMicrosoftCallback(input(), listed)).resolves.toMatchObject({ ok: true });
    const pinned = deps({ ...PAIR, AUTH_MICROSOFT_TENANT: TENANT });
    await expect(completeMicrosoftCallback(input(), pinned)).resolves.toEqual({ ok: false, error: "AccessDenied" });
  });

  it("refuses an account without xms_edov, a guest, and a tenant off the list, before admission", async () => {
    for (const token of [
      claims({ xms_edov: undefined }),
      claims({ acct: 1 }),
      claims({ tid: OTHER }),
    ]) {
      const d = deps({ ...PAIR, ENTRA_ALLOWED_TENANTS: TENANT }, { domainAllowed: () => true }, token);
      await expect(completeMicrosoftCallback(input(), d)).resolves.toEqual({ ok: false, error: "AccessDenied" });
      expect(d.admit).not.toHaveBeenCalled();
    }
  });

  it("checks state before the code is ever exchanged", async () => {
    const d = deps(PAIR, { domainAllowed: () => true });
    await expect(completeMicrosoftCallback(input("code=c&state=forged"), d)).resolves.toEqual({ ok: false, error: "MicrosoftAuth" });
    await expect(
      completeMicrosoftCallback({ params: new URLSearchParams("code=c&state=st"), stored: null, returnTo: undefined }, d),
    ).resolves.toEqual({ ok: false, error: "MicrosoftAuth" });
    expect(d.exchange).not.toHaveBeenCalled();
  });

  it("is a configuration error while the door is dark, and passes on admission's refusal", async () => {
    await expect(completeMicrosoftCallback(input(), deps({}))).resolves.toEqual({ ok: false, error: "Configuration" });
    const refused = deps(PAIR, { domainAllowed: () => true, admit: vi.fn(async () => ({ ok: false as const, reason: "deactivated" as const })) });
    await expect(completeMicrosoftCallback(input(), refused)).resolves.toEqual({ ok: false, error: "AccessDenied" });
  });

  it("never follows an off-site return path", async () => {
    const d = deps(PAIR, { domainAllowed: () => true });
    await expect(completeMicrosoftCallback(input(undefined, "https://evil.example/x"), d)).resolves.toMatchObject({ redirectTo: "/" });
  });
});
