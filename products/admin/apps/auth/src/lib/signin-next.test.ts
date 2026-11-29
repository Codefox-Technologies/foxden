import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/client", () => ({ db: {} }));

const { isIdentitySignInNext } = await import("./signin-next");
const { resolveConsentScope } = await import("@/modules/mcp-oauth/service");

/**
 * Which sign-ins skip the console's `management` requirement. Getting this
 * wrong in the permissive direction would not open the console (every console
 * page re-checks `management`), but it is still the door, so it is pinned.
 */
describe("isIdentitySignInNext", () => {
  it("lets a product sign-in and a suite gateway consent through the IdP path", () => {
    expect(isIdentitySignInNext("/api/authorize?client_id=fennec")).toBe(true);
    expect(isIdentitySignInNext("/oauth/authorize?client_id=c&scope=suite&state=s")).toBe(true);
    expect(isIdentitySignInNext("/oauth/authorize?client_id=c&resource=https%3A%2F%2Fadmin.example.com%2Fapi%2Fsuite%2Fmcp")).toBe(true);
    expect(isIdentitySignInNext("/connections")).toBe(true);
  });

  it("lands an invitation's sign-in on the person's own Access tab", () => {
    expect(isIdentitySignInNext("/profile/access")).toBe(true);
    expect(isIdentitySignInNext("/profile/../people")).toBe(false);
  });

  it("treats every MCP consent as the gateway's, since the console's own server was retired", () => {
    expect(isIdentitySignInNext("/oauth/authorize?client_id=c&scope=mcp")).toBe(true);
    expect(isIdentitySignInNext("/oauth/authorize?client_id=c")).toBe(true);
  });

  it("keeps everything else on the management-gated sign-in", () => {
    expect(isIdentitySignInNext("/mcp")).toBe(false);
    expect(isIdentitySignInNext("/oauth/authorize/../people")).toBe(false);
    expect(isIdentitySignInNext("/")).toBe(false);
    expect(isIdentitySignInNext("/connections/../people")).toBe(false);
    expect(isIdentitySignInNext("/elsewhere?next=/oauth/authorize?scope=suite")).toBe(false);
    expect(isIdentitySignInNext(null)).toBe(false);
  });
});

describe("resolveConsentScope", () => {
  it("is always the gateway, whatever resource or scope the client sent", () => {
    expect(resolveConsentScope({ resource: "https://admin.example.com/api/suite/mcp" })).toBe("suite");
    expect(resolveConsentScope({ resource: "https://admin.example.com/api/mcp", scope: "mcp" })).toBe("suite");
    expect(resolveConsentScope({ scope: "mcp" })).toBe("suite");
    expect(resolveConsentScope({ scope: "" })).toBe("suite");
    expect(resolveConsentScope({ resource: "not a url" })).toBe("suite");
  });
});
