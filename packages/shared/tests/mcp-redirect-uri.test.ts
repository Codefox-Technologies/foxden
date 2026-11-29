import { describe, expect, it } from "vitest";
import {
  CLAUDE_MCP_REDIRECT_URIS,
  isAllowedMcpRedirectUri,
  isTrustedRelyingPartyRedirectUri,
  isUnfamiliarMcpRedirectUri,
  matchesMcpGrantRedirectUri,
  matchesRegisteredMcpRedirectUri,
  redirectDisplayTarget,
} from "../src/mcp/redirect-uri";

describe("isAllowedMcpRedirectUri", () => {
  it("accepts http loopback (Claude Code / Desktop local flow)", () => {
    expect(isAllowedMcpRedirectUri("http://127.0.0.1:53210/callback")).toBe(true);
    expect(isAllowedMcpRedirectUri("http://localhost:8080/cb")).toBe(true);
    expect(isAllowedMcpRedirectUri("http://[::1]:3000/cb")).toBe(true);
  });

  it("accepts Claude's hosted connector callbacks", () => {
    for (const uri of CLAUDE_MCP_REDIRECT_URIS) expect(isAllowedMcpRedirectUri(uri)).toBe(true);
  });

  it("accepts every other client's callback: hosted https and an app's own scheme", () => {
    expect(isAllowedMcpRedirectUri("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(isAllowedMcpRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isAllowedMcpRedirectUri("vscode://vscode.github-authentication/did-authenticate")).toBe(true);
    expect(isAllowedMcpRedirectUri("com.example.app:/oauth2redirect")).toBe(true);
  });

  it("marks an https callback Codefox does not know, so consent can warn", () => {
    // The attack open https lets in: a stranger registers their own callback and
    // sends a teammate the authorize link. Consent names the host and warns.
    expect(isUnfamiliarMcpRedirectUri("https://evil.example/cb")).toBe(true);
    expect(isUnfamiliarMcpRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(false);
    expect(isUnfamiliarMcpRedirectUri("http://127.0.0.1:5000/cb")).toBe(false);
    // An app's own scheme is claimable by any app, so it needs the confirmation too.
    expect(isUnfamiliarMcpRedirectUri("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isUnfamiliarMcpRedirectUri("http://[::1]:5000/cb")).toBe(false);
    expect(isUnfamiliarMcpRedirectUri("https://pmc.example/cb", ["https://pmc.example"])).toBe(false);
  });

  it("refuses schemes a browser runs or reads itself, remote http, credentials and fragments", () => {
    for (const uri of [
      "javascript:alert(1)",
      "data:text/html,hi",
      "file:///etc/passwd",
      "blob:https://x.example/1",
      "about:blank",
      "http://evil.example/cb",
      "https://u:p@evil.example/cb",
      "https://app.example/cb#frag",
      "cursor://x/cb#frag",
      "not a url",
    ])
      expect(isAllowedMcpRedirectUri(uri), uri).toBe(false);
  });

  it("names where the code goes for each kind", () => {
    expect(redirectDisplayTarget("https://chatgpt.com/connector_platform_oauth_redirect")).toBe("chatgpt.com");
    expect(redirectDisplayTarget("http://127.0.0.1:33418/")).toBe("127.0.0.1:33418");
    expect(redirectDisplayTarget("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(
      "cursor://anysphere.cursor-mcp",
    );
    expect(redirectDisplayTarget("com.example.app:/oauth2redirect")).toBe("com.example.app");
  });
});

describe("matchesRegisteredMcpRedirectUri", () => {
  const registered = [
    "http://127.0.0.1:53682/callback/fixed",
    "https://claude.ai/api/mcp/auth_callback",
  ];

  it("allows a native client's loopback callback port and host spelling to change", () => {
    expect(
      matchesRegisteredMcpRedirectUri(registered, "http://127.0.0.1:62367/callback/fixed")
    ).toBe(true);
    expect(matchesRegisteredMcpRedirectUri(registered, "http://localhost:62367/callback/fixed")).toBe(
      true
    );
    expect(matchesRegisteredMcpRedirectUri(registered, "http://[::1]:62367/callback/fixed")).toBe(
      true
    );
  });

  it("keeps every loopback component except the port and host spelling exact", () => {
    expect(
      matchesRegisteredMcpRedirectUri(registered, "http://127.0.0.1:62367/callback/other")
    ).toBe(false);
    expect(
      matchesRegisteredMcpRedirectUri(registered, "http://127.0.0.1:62367/callback/fixed?next=1")
    ).toBe(false);
  });

  it("keeps hosted callbacks exact", () => {
    expect(
      matchesRegisteredMcpRedirectUri(registered, "https://claude.ai/api/mcp/auth_callback")
    ).toBe(true);
    expect(
      matchesRegisteredMcpRedirectUri(registered, "https://claude.ai/api/mcp/auth_callback?next=1")
    ).toBe(false);
    expect(
      matchesRegisteredMcpRedirectUri(registered, "https://evil.example/callback/fixed")
    ).toBe(false);
  });
});

describe("matchesMcpGrantRedirectUri", () => {
  it("accepts only a loopback host spelling change during code redemption", () => {
    const authorized = "http://localhost:62367/callback/fixed";
    expect(matchesMcpGrantRedirectUri(authorized, "http://127.0.0.1:62367/callback/fixed")).toBe(
      true
    );
    expect(matchesMcpGrantRedirectUri(authorized, "http://[::1]:62367/callback/fixed")).toBe(true);
    expect(matchesMcpGrantRedirectUri(authorized, "http://127.0.0.1:62368/callback/fixed")).toBe(
      false
    );
    expect(matchesMcpGrantRedirectUri(authorized, "http://127.0.0.1:62367/callback/other")).toBe(
      false
    );
  });

  it("keeps hosted and remote redirects exact", () => {
    expect(
      matchesMcpGrantRedirectUri(
        "https://claude.ai/api/mcp/auth_callback",
        "https://claude.ai/api/mcp/auth_callback"
      )
    ).toBe(true);
    expect(
      matchesMcpGrantRedirectUri(
        "https://claude.ai/api/mcp/auth_callback",
        "https://claude.ai/api/mcp/auth_callback?next=1"
      )
    ).toBe(false);
    expect(matchesMcpGrantRedirectUri("https://evil.example/cb", "https://evil.example/cb2")).toBe(
      false
    );
  });
});

describe("isTrustedRelyingPartyRedirectUri", () => {
  const origins = ["https://pmc.example.com"];
  it("accepts an exact https path on a trusted origin only", () => {
    expect(isTrustedRelyingPartyRedirectUri("https://pmc.example.com/cb", origins)).toBe(true);
    expect(isTrustedRelyingPartyRedirectUri("https://pmc.example.com/cb", [])).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("https://other.example.com/cb", origins)).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("http://pmc.example.com/cb", origins)).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("https://u:p@pmc.example.com/cb", origins)).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("https://pmc.example.com/cb#x", origins)).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("https://pmc.example.com/", origins)).toBe(false);
    expect(isTrustedRelyingPartyRedirectUri("not a url", origins)).toBe(false);
  });
});
