import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// `lib/calendar.ts` starts with `import "server-only"` because it holds OAuth
// secrets. Stub that guard so vitest can import the module — same pattern as
// `lib/calendar-events.test.ts`.
vi.mock("server-only", () => ({}));

// `stateSecret()` prefers CALENDAR_TOKEN_KEY over AUTH_SECRET and throws when
// neither is set. Set it before the import so nothing in this file depends on
// the ambient environment.
const SECRET = "calendar-state-test-secret";
process.env.CALENDAR_TOKEN_KEY = SECRET;

const { signState, verifyState } = await import("./calendar");

function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Mint a state the way `signState` does, but with a payload of our choosing —
 * how this file reaches shapes the real signer will not produce: the legacy
 * no-`p` payload, an expired timestamp, an unknown provider, and a signature
 * from a key the app does not hold.
 */
function forge(payload: Record<string, unknown>, secret = SECRET): string {
  const encoded = b64url(Buffer.from(JSON.stringify(payload)));
  const sig = b64url(createHmac("sha256", secret).update(encoded).digest());
  return `${encoded}.${sig}`;
}

describe("calendar OAuth state", () => {
  it("round-trips the user and provider for google", () => {
    expect(verifyState(signState("user-1", "google"))).toEqual({
      userId: "user-1",
      provider: "google",
    });
  });

  it("round-trips the user and provider for microsoft", () => {
    expect(verifyState(signState("user-1", "microsoft"))).toEqual({
      userId: "user-1",
      provider: "microsoft",
    });
  });

  it("gives two calls different states", () => {
    // The nonce is what stops a state being a stable per-user token.
    expect(signState("user-1", "google")).not.toBe(signState("user-1", "google"));
  });

  it("carries where a booking flow returns to, and nothing else in that slot", () => {
    expect(verifyState(signState("user-1", "microsoft", "booking"))).toEqual({
      userId: "user-1",
      provider: "microsoft",
      next: "booking",
    });
    expect(verifyState(signState("user-1", "google"))).not.toHaveProperty("next");
  });

  it("reads a legacy payload with no provider claim as google", () => {
    // A consent flow started by the previous image lands on the new one during
    // a rolling deploy. Every such flow was Google; bouncing it to
    // `?calendar=error` would fail the user for a version skew they did not
    // cause.
    const legacy = forge({ u: "user-1", t: Date.now(), n: "nonce" });
    expect(verifyState(legacy)).toEqual({ userId: "user-1", provider: "google" });
  });

  it("rejects an unrecognised provider rather than defaulting", () => {
    // Fail closed: a `p` we did not write is not a provider choice.
    expect(verifyState(forge({ u: "user-1", p: "okta", t: Date.now() }))).toBeNull();
    expect(verifyState(forge({ u: "user-1", p: null, t: Date.now() }))).toBeNull();
    expect(verifyState(forge({ u: "user-1", p: 7, t: Date.now() }))).toBeNull();
  });

  it("rejects a state signed with a different secret", () => {
    // The whole point of putting the provider under the HMAC: without the
    // app's key you cannot choose which IdP the callback exchanges against.
    expect(verifyState(forge({ u: "user-1", p: "microsoft", t: Date.now() }, "wrong"))).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const state = signState("user-1", "google");
    const [payload, sig] = state.split(".");
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(verifyState(`${payload}.${flipped}`)).toBeNull();
    // A signature of the wrong length is refused, not thrown on: the bare
    // `timingSafeEqual` throws on unequal buffers.
    expect(verifyState(`${payload}.${sig.slice(0, -1)}`)).toBeNull();
  });

  it("rejects a payload swapped under a valid signature", () => {
    const [, sig] = signState("user-1", "google").split(".");
    const swapped = b64url(Buffer.from(JSON.stringify({ u: "user-2", p: "google", t: Date.now() })));
    expect(verifyState(`${swapped}.${sig}`)).toBeNull();
  });

  it("rejects a state older than ten minutes", () => {
    const stale = forge({ u: "user-1", p: "google", t: Date.now() - 11 * 60_000 });
    expect(verifyState(stale)).toBeNull();
    // Just inside the window still verifies, so the test above is about the
    // expiry and not about `forge` producing something unreadable.
    const fresh = forge({ u: "user-1", p: "google", t: Date.now() - 9 * 60_000 });
    expect(verifyState(fresh)).toEqual({ userId: "user-1", provider: "google" });
  });

  it("rejects malformed and missing states", () => {
    expect(verifyState(null)).toBeNull();
    expect(verifyState("")).toBeNull();
    expect(verifyState("no-dot-here")).toBeNull();
    expect(verifyState(".")).toBeNull();
    expect(verifyState(forge({ u: 42, p: "google", t: Date.now() }))).toBeNull();
    expect(verifyState(forge({ u: "user-1", p: "google" }))).toBeNull();
    expect(verifyState(`${b64url(Buffer.from("not json"))}.sig`)).toBeNull();
  });
});
