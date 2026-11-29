import { describe, expect, it, vi } from "vitest";
import {
  OAuthNeedsReconnectError,
  OAuthTokenError,
  authorizeUrl,
  exchangeCode,
  freshAccessToken,
  refreshAccessToken,
  grantIsDead,
  hmacSigner,
  refreshNeedsReconnect,
  signOAuthState,
  verifyOAuthState,
  type OAuthClient,
} from "../src/integrations/oauth.ts";

const answer = (status: number, body: unknown) => async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const client = (fetch: OAuthClient["fetch"]): OAuthClient => ({
  label: "Google", tokenEndpoint: "https://t.test/token", clientId: "id", clientSecret: "sec", redirectUri: "https://app/cb", fetch,
});

describe("signed state", () => {
  const sign = hmacSigner("s3cret");
  it("round-trips claims", () => {
    const s = signOAuthState({ u: "user1", p: "microsoft" }, sign, "n");
    expect(verifyOAuthState(s, sign, 60_000)).toMatchObject({ u: "user1", p: "microsoft" });
  });
  it("rejects a forged signature, another secret, an expired and a malformed state", () => {
    const s = signOAuthState({ u: "user1" }, sign, "n");
    const [payload] = s.split(".");
    expect(verifyOAuthState(`${payload}.AAAA`, sign, 60_000)).toBeNull();
    expect(verifyOAuthState(s, hmacSigner("other"), 60_000)).toBeNull();
    expect(verifyOAuthState(s, sign, -1)).toBeNull();
    expect(verifyOAuthState("nodot", sign, 60_000)).toBeNull();
    expect(verifyOAuthState(null, sign, 60_000)).toBeNull();
  });
  it("rejects a tampered payload that keeps the old signature (the attack: swap the user id)", () => {
    const s = signOAuthState({ u: "victim" }, sign, "n");
    const forged = Buffer.from(JSON.stringify({ u: "attacker", t: Date.now(), n: "n" })).toString("base64url");
    expect(verifyOAuthState(`${forged}.${s.split(".")[1]}`, sign, 60_000)).toBeNull();
  });
});

describe("authorizeUrl", () => {
  it("carries the product's scopes and extras, with state last-written", () => {
    const u = new URL(authorizeUrl({ endpoint: "https://a.test/auth", clientId: "id", redirectUri: "https://app/cb", scopes: ["a", "b"], state: "st", extra: { access_type: "offline" } }));
    expect(u.searchParams.get("scope")).toBe("a b");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("state")).toBe("st");
    expect(u.searchParams.get("response_type")).toBe("code");
  });
});

describe("refreshNeedsReconnect (invalid_grant rules)", () => {
  it.each([
    "invalid_grant", "interaction_required", "AADSTS70000", "AADSTS70008", "AADSTS700082", "AADSTS50173",
  ])("%s is a dead grant", (code) => expect(refreshNeedsReconnect(`Google token refresh failed (400): ${code}`)).toBe(true));
  it.each([
    "Google token refresh failed (503): upstream", "Microsoft token refresh failed (429): slow down", "fetch failed", "AADSTS700082x", "not_invalid_grants",
  ])("%s is transient", (text) => expect(refreshNeedsReconnect(text)).toBe(false));
});

describe("exchangeCode", () => {
  it("parses tokens and granted scopes", async () => {
    const t = await exchangeCode(client(answer(200, { access_token: "a", refresh_token: "r", expires_in: 100, scope: "x y" })), "code");
    expect(t).toMatchObject({ accessToken: "a", refreshToken: "r", grantedScopes: ["x", "y"] });
  });
  it("throws OAuthTokenError with status first and the OAuth code", async () => {
    const err = await exchangeCode(client(answer(400, { error: "invalid_grant" })), "c").catch((e) => e);
    expect(err).toBeInstanceOf(OAuthTokenError);
    expect(err.message).toMatch(/^Google token exchange failed \(400\):/);
    expect(err.code).toBe("invalid_grant");
    expect(grantIsDead(err)).toBe(true);
  });
});

const refresher = (f: OAuthClient["fetch"]) => (r: string) => refreshAccessToken(client(f), r);

describe("freshAccessToken", () => {
  const store = () => ({ saveRefreshed: vi.fn(async (_t: { accessToken: string; tokenExpiry: string; refreshToken?: string }) => {}), markNeedsReconnect: vi.fn(async () => {}) });
  const far = new Date(Date.now() + 3_600_000).toISOString();
  it("uses the stored token while it has time, without a request", async () => {
    const f = vi.fn();
    const s = store();
    expect(await freshAccessToken(refresher(f), { accessToken: "have", tokenExpiry: far, refreshToken: "r", needsReconnect: false }, s)).toBe("have");
    expect(f).not.toHaveBeenCalled();
  });
  it("persists a rotated refresh token", async () => {
    const s = store();
    const tok = await freshAccessToken(refresher(answer(200, { access_token: "new", refresh_token: "r2", expires_in: 100 })), { refreshToken: "r", needsReconnect: false }, s);
    expect(tok).toBe("new");
    expect(s.saveRefreshed).toHaveBeenCalledWith(expect.objectContaining({ accessToken: "new", refreshToken: "r2" }));
  });
  it("leaves the stored refresh token alone when the provider does not rotate", async () => {
    const s = store();
    await freshAccessToken(refresher(answer(200, { access_token: "new", expires_in: 100 })), { refreshToken: "r", needsReconnect: false }, s);
    expect(s.saveRefreshed.mock.calls[0]![0].refreshToken).toBeUndefined();
  });
  it("marks a dead grant once and then short-circuits", async () => {
    const s = store();
    const f = vi.fn(answer(400, { error: "invalid_grant" }));
    await expect(freshAccessToken(refresher(f), { refreshToken: "r", needsReconnect: false }, s)).rejects.toBeInstanceOf(OAuthNeedsReconnectError);
    expect(s.markNeedsReconnect).toHaveBeenCalledTimes(1);
    await expect(freshAccessToken(refresher(f), { refreshToken: "r", needsReconnect: true }, s)).rejects.toBeInstanceOf(OAuthNeedsReconnectError);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not demote a working connection for an outage", async () => {
    const s = store();
    await expect(freshAccessToken(refresher(answer(503, "down")), { refreshToken: "r", needsReconnect: false }, s)).rejects.toBeInstanceOf(OAuthTokenError);
    expect(s.markNeedsReconnect).not.toHaveBeenCalled();
  });
});
