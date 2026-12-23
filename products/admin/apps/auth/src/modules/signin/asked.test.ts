import { describe, expect, it } from "vitest";
import { ASK_COOLDOWN_MS, LINK_TTL_MS, afterSignIn, readAsked, waitUntil, withAsk } from "./asked";

/**
 * Worked out from the browser's own asks, for any address, so the answer is the same whether or not the
 * address has an account.
 */
describe("what this browser asked the email sign-in form for", () => {
  const t0 = 1_800_000_000_000;

  it("makes a second ask for the same address wait a minute, and says until when", () => {
    const asked = withAsk(null, "Alex@Acme.com", t0);
    expect(waitUntil(asked, "alex@acme.com", t0 + 5_000)).toBe(t0 + ASK_COOLDOWN_MS);
    expect(waitUntil(asked, "alex@acme.com", t0 + ASK_COOLDOWN_MS)).toBeNull();
  });

  it("does not make another address wait", () => {
    expect(waitUntil(withAsk(null, "alex@acme.com", t0), "sam@acme.com", t0 + 1)).toBeNull();
  });

  it("after three asks in ten minutes waits until the oldest link has expired", () => {
    let asked = withAsk(null, "alex@acme.com", t0);
    asked = withAsk(asked, "alex@acme.com", t0 + 2 * 60_000);
    asked = withAsk(asked, "alex@acme.com", t0 + 4 * 60_000);
    expect(waitUntil(asked, "alex@acme.com", t0 + 6 * 60_000)).toBe(t0 + LINK_TTL_MS);
    expect(waitUntil(afterSignIn(asked), "alex@acme.com", t0 + 6 * 60_000)).toBeNull();
  });

  it("reads nothing from a cookie it did not write, and forgets asks older than a link lives", () => {
    expect(readAsked("not json", t0)).toBeNull();
    expect(readAsked(JSON.stringify({ email: 7, at: [t0] }), t0)).toBeNull();
    expect(readAsked(JSON.stringify({ email: "a@b.co", at: [t0 + 60_000] }), t0)).toBeNull();
    expect(readAsked(JSON.stringify({ email: "a@b.co", at: [t0 - LINK_TTL_MS - 1, t0 - 1000] }), t0)).toEqual({ email: "a@b.co", at: [t0 - 1000] });
  });
});
