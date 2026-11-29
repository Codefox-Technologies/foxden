import { describe, expect, it } from "vitest";
import { oauthKeyLabel } from "./service";

/**
 * `mcp_api_keys.label` carries a CHECK of 1–64 characters, and a client name
 * is whatever a stranger put in a DCR body (up to 200). A label that trips the
 * CHECK would fail the token exchange after the code was already burned.
 */
describe("oauthKeyLabel", () => {
  it("names the client", () => {
    expect(oauthKeyLabel("Claude (claude.ai)")).toBe("OAuth · Claude (claude.ai)");
  });

  it("never exceeds the column's 64-character CHECK", () => {
    const label = oauthKeyLabel("x".repeat(200));
    expect(label.length).toBe(64);
    expect(label.endsWith("…")).toBe(true);
  });

  it("never produces an empty-named label", () => {
    expect(oauthKeyLabel("   ")).toBe("OAuth · MCP client");
  });
});
