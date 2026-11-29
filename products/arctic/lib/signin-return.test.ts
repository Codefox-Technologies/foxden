import { describe, expect, it } from "vitest";
import { signInReturnPath } from "./signin-return";

describe("signInReturnPath", () => {
  it("preserves a safe Auth.js callback URL", () => {
    const params = new URLSearchParams({ callbackUrl: "/m/meeting-1?tab=transcript" });
    expect(signInReturnPath(params)).toBe("/m/meeting-1?tab=transcript");
  });

  it("rejects an absolute callback URL", () => {
    const params = new URLSearchParams({ callbackUrl: "https://attacker.example/path" });
    expect(signInReturnPath(params)).toBe("/");
  });

  it("rejects the paths a prefix check let through: backslash and control-character tricks", () => {
    for (const callbackUrl of ["/\\evil.example", "/\t/evil.example", "//evil.example"]) {
      expect(signInReturnPath(new URLSearchParams({ callbackUrl }))).toBe("/");
    }
  });

  // The live test: Auth.js's own redirect writes an absolute callbackUrl, and every deep link
  // landed on / after sign-in.
  it("reads an absolute callback URL on this app's own origin as its path", () => {
    const own = "https://meet.example.test";
    const params = new URLSearchParams({ callbackUrl: `${own}/settings/notifications?tab=email#top` });
    expect(signInReturnPath(params, own)).toBe("/settings/notifications?tab=email#top");
    expect(signInReturnPath(new URLSearchParams({ callbackUrl: `${own}/?q=Velmora` }), `${own}/`)).toBe("/?q=Velmora");
  });

  it("still refuses an absolute callback URL on any other origin, a look-alike host included", () => {
    const own = "https://meet.example.test";
    for (const callbackUrl of ["https://attacker.example/settings", "https://meet.example.test.attacker.example/x", "http://meet.example.test/x", "javascript:alert(1)"]) {
      expect(signInReturnPath(new URLSearchParams({ callbackUrl }), own), callbackUrl).toBe("/");
    }
  });

  it("ignores the query of a retired MCP authorization request", () => {
    const params = new URLSearchParams({ response_type: "code", client_id: "codex-client", redirect_uri: "http://127.0.0.1/cb", code_challenge: "c" });
    expect(signInReturnPath(params)).toBe("/");
  });
});
