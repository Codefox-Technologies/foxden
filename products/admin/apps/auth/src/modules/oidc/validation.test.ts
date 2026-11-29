import { describe, expect, it } from "vitest";
import { needsFreshSignIn, resumeAfterSignIn } from "./validation";

const NOW = new Date("2026-11-16T12:00:00Z");
const ago = (s: number) => new Date(NOW.getTime() - s * 1000);
const q = (s: string) => new URLSearchParams(s);

describe("needsFreshSignIn (amendment S4)", () => {
  it("leaves a product that asks for neither exactly as before", () => {
    expect(needsFreshSignIn(q("client_id=pampas"), ago(86_000), NOW)).toEqual({ ok: true, fresh: false });
  });

  it("prompt=login always sends a known person through a sign-in again", () => {
    expect(needsFreshSignIn(q("prompt=login"), ago(1), NOW)).toEqual({ ok: true, fresh: true });
  });

  it("max_age sends them again only when the last real sign-in is older than it", () => {
    expect(needsFreshSignIn(q("max_age=300"), ago(299), NOW)).toEqual({ ok: true, fresh: false });
    expect(needsFreshSignIn(q("max_age=300"), ago(301), NOW)).toEqual({ ok: true, fresh: true });
    expect(needsFreshSignIn(q("max_age=0"), ago(1), NOW)).toEqual({ ok: true, fresh: true });
  });

  it("ignores another prompt value, as it always has", () => {
    expect(needsFreshSignIn(q("prompt=none"), ago(1), NOW)).toEqual({ ok: true, fresh: false });
  });

  it("refuses a malformed max_age rather than serving a product that asked for a bound without one", () => {
    for (const bad of ["-1", "1e3", "abc", "", "1.5", "9999999"]) {
      expect(needsFreshSignIn(q(`max_age=${bad}`), ago(1), NOW), bad).toEqual({ ok: false });
    }
  });
});

describe("resumeAfterSignIn", () => {
  it("drops prompt and max_age so the sign-in that answered them does not loop, and keeps everything else", () => {
    const resumed = resumeAfterSignIn(
      "?client_id=pampas&redirect_uri=https%3A%2F%2Fforms.test%2Fcb&state=s&prompt=login&max_age=0&code_challenge=c&code_challenge_method=S256",
    );
    const params = new URL(resumed, "http://x").searchParams;
    expect(new URL(resumed, "http://x").pathname).toBe("/api/authorize");
    expect(params.get("prompt")).toBeNull();
    expect(params.get("max_age")).toBeNull();
    expect(params.get("redirect_uri")).toBe("https://forms.test/cb");
    expect(params.get("state")).toBe("s");
    expect(params.get("code_challenge_method")).toBe("S256");
  });
});
