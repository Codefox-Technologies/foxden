import { describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", () => ({
  // APP_SECRET is what common/crypto derives the state-signing key from.
  env: () => ({
    APP_ORIGIN: "https://crm.codefox.ai",
    GOOGLE_CLIENT_ID: "cid",
    APP_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
  }),
}));

const { signState, verifyState, claimsFromIdToken } = await import("./oauth");

/** Build an unsigned JWT the way Google's token endpoint would. */
function idToken(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b64({ alg: "RS256" })}.${b64(payload)}.sig`;
}

describe("oauth state", () => {
  it("round-trips both flows", () => {
    expect(verifyState(signState("login", "nonce123"))).toEqual({
      flow: "login",
      subject: "nonce123",
    });
    expect(verifyState(signState("connect", "usr_1"))).toEqual({
      flow: "connect",
      subject: "usr_1",
    });
  });

  it("rejects a tampered flow", () => {
    // Swapping connect→login on a signed state must not validate: otherwise a
    // connect state could be replayed to mint a session.
    const state = signState("connect", "usr_1");
    expect(verifyState(state.replace("connect", "login"))).toBeNull();
  });

  it("rejects a tampered subject", () => {
    const state = signState("connect", "usr_1");
    expect(verifyState(state.replace("usr_1", "usr_2"))).toBeNull();
  });

  it("rejects garbage, empty and legacy 3-part states", () => {
    expect(verifyState(null)).toBeNull();
    expect(verifyState("")).toBeNull();
    expect(verifyState("a.b.c")).toBeNull();
    expect(verifyState("login.nonce.ts.badsig")).toBeNull();
  });

  it("rejects an expired state", () => {
    const state = signState("login", "n1");
    expect(verifyState(state, -1)).toBeNull();
  });
});

describe("claimsFromIdToken", () => {
  it("extracts and normalizes claims", () => {
    const c = claimsFromIdToken(
      idToken({
        email: "Zoltan@Codefox.AI",
        email_verified: true,
        hd: "Codefox.ai",
        name: " Zoltan ",
        sub: "108234567890123456789",
      }),
    );
    expect(c).toEqual({
      email: "zoltan@codefox.ai",
      emailVerified: true,
      hd: "codefox.ai",
      name: "Zoltan",
      sub: "108234567890123456789",
    });
  });

  it("reports no subject when the token carries none", () => {
    expect(claimsFromIdToken(idToken({ email: "a@b.co", email_verified: true }))?.sub).toBeNull();
  });

  it('accepts email_verified serialized as the string "true"', () => {
    expect(claimsFromIdToken(idToken({ email: "a@b.co", email_verified: "true" }))?.emailVerified)
      .toBe(true);
  });

  it("treats any other email_verified value as unverified", () => {
    expect(claimsFromIdToken(idToken({ email: "a@b.co", email_verified: "yes" }))?.emailVerified)
      .toBe(false);
    expect(claimsFromIdToken(idToken({ email: "a@b.co" }))?.emailVerified).toBe(false);
  });

  it("reports no hosted domain for consumer accounts", () => {
    expect(claimsFromIdToken(idToken({ email: "a@gmail.com", email_verified: true }))?.hd).toBeNull();
  });

  it("returns null for absent, malformed or email-less tokens", () => {
    expect(claimsFromIdToken(undefined)).toBeNull();
    expect(claimsFromIdToken("not-a-jwt")).toBeNull();
    expect(claimsFromIdToken(idToken({ email_verified: true }))).toBeNull();
  });
});
