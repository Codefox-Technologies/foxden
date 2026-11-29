import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  env: () => ({ APP_ORIGIN: "https://admin.example.com/" }),
}));

const { GET } = await import("./route");

/**
 * A discovery document is read by client libraries and acted on, so every
 * entry is a promise about this issuer's behaviour. These tests pin the
 * promises that would silently produce a broken client if they drifted — and
 * the omissions, which are load-bearing in the same way.
 */
describe("GET /.well-known/openid-configuration", () => {
  async function doc(): Promise<Record<string, unknown>> {
    return (await (await GET()).json()) as Record<string, unknown>;
  }

  /**
   * `iss` in a signed assertion is `APP_ORIGIN` with trailing slashes stripped,
   * and a verifier compares those two strings byte for byte. If discovery
   * advertised the un-stripped origin, a conformant client would reject every
   * assertion this issuer signs on an `iss` mismatch.
   */
  it("advertises the issuer exactly as signAssertion writes it — no trailing slash", async () => {
    expect(await doc()).toMatchObject({ issuer: "https://admin.example.com" });
  });

  it("points at the endpoints that exist, including the rewritten JWKS path", async () => {
    expect(await doc()).toMatchObject({
      authorization_endpoint: "https://admin.example.com/api/authorize",
      token_endpoint: "https://admin.example.com/api/token",
      jwks_uri: "https://admin.example.com/.well-known/jwks.json",
    });
  });

  /**
   * S256 alone. Advertising `plain` — or an empty list, which some clients read
   * as "PKCE optional" — would produce a request `authorizeParamsSchema`
   * refuses with `pkce_method_unsupported` or `pkce_required`.
   */
  it("advertises S256 as the only code challenge method", async () => {
    expect((await doc()).code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("advertises the frozen signing algorithm", async () => {
    expect((await doc()).id_token_signing_alg_values_supported).toEqual(["EdDSA"]);
  });

  it("advertises code as the only response type and authorization_code as the only grant", async () => {
    const d = await doc();
    expect(d.response_types_supported).toEqual(["code"]);
    expect(d.grant_types_supported).toEqual(["authorization_code"]);
  });

  /**
   * Public clients. `/api/token` authenticates the request — the code is bound
   * to its client and burned on first use — not a caller holding a secret.
   * Claiming `client_secret_post` would make a conformant client send a secret
   * it does not have and be refused.
   */
  it("declares public clients, not shared secrets", async () => {
    expect((await doc()).token_endpoint_auth_methods_supported).toEqual(["none"]);
  });

  it("names every claim an assertion actually carries", async () => {
    expect((await doc()).claims_supported).toEqual(
      expect.arrayContaining(["sub", "aud", "iss", "email", "orgId", "app_role", "grants"]),
    );
  });

  /**
   * The omissions, asserted. A client that sees `userinfo_endpoint` will call
   * it; one that sees `refresh_token` will try to hold access past a
   * revocation; one that sees `nonce` support will send a nonce and wait for an
   * echo that this issuer does not mint. None of the three exists, so none is
   * advertised — and a future PR that adds an entry here has to add the
   * capability too, because this test is what notices.
   */
  it("advertises nothing it cannot do", async () => {
    const d = await doc();
    expect(d).not.toHaveProperty("userinfo_endpoint");
    expect(d).not.toHaveProperty("registration_endpoint");
    expect(d.grant_types_supported).not.toContain("refresh_token");
    expect(d.claims_supported).not.toContain("nonce");
  });

  it("advertises suite sign-out: the end-session address and the back channel with `sid`", async () => {
    const d = await doc();
    expect(d.end_session_endpoint).toMatch(/\/api\/end-session$/);
    expect(d.backchannel_logout_supported).toBe(true);
    expect(d.backchannel_logout_session_supported).toBe(true);
    expect(d.claims_supported).toContain("sid");
  });

  it("advertises auth_time, which a product's step-up reads (amendment S4)", async () => {
    expect((await doc()).claims_supported).toContain("auth_time");
  });

  it("is cacheable for no longer than the JWKS it points at", async () => {
    expect((await GET()).headers.get("cache-control")).toBe(
      "public, max-age=300, must-revalidate",
    );
  });
});
