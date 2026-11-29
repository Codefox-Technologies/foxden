import { describe, expect, it } from "vitest";
import { backchannelUrlFor, isAllowedPostLogoutUri } from "./logout";

describe("backchannelUrlFor", () => {
  it("is the registered callback's sibling", () => {
    expect(backchannelUrlFor("https://sign.example.com/api/auth/codefox/callback")).toBe(
      "https://sign.example.com/api/auth/codefox/backchannel-logout",
    );
  });

  it("keeps a product served under a path (the playground's /sign)", () => {
    expect(backchannelUrlFor("https://play.example.com/sign/api/auth/codefox/callback")).toBe(
      "https://play.example.com/sign/api/auth/codefox/backchannel-logout",
    );
  });

  it("has no answer for a redirect URI that is not the estate callback", () => {
    expect(backchannelUrlFor("https://app.example.com/oauth/return")).toBeNull();
    expect(backchannelUrlFor("not a url")).toBeNull();
  });
});

describe("isAllowedPostLogoutUri", () => {
  const registered = ["https://sign.example.com/api/auth/codefox/callback"];

  it("takes the product's own sign-in page", () => {
    expect(isAllowedPostLogoutUri("https://sign.example.com/login?signed_out=1", registered)).toBe(true);
  });

  it("refuses another origin (the sign-out address as an open redirect)", () => {
    expect(isAllowedPostLogoutUri("https://evil.example/login", registered)).toBe(false);
    expect(isAllowedPostLogoutUri("https://sign.example.com.evil.example/login", registered)).toBe(false);
    expect(isAllowedPostLogoutUri("http://sign.example.com/login", registered)).toBe(false);
  });

  it("refuses credentials in the URL and schemes a browser would run", () => {
    expect(isAllowedPostLogoutUri("https://user:pw@sign.example.com/login", registered)).toBe(false);
    expect(isAllowedPostLogoutUri("javascript:alert(1)", registered)).toBe(false);
    expect(isAllowedPostLogoutUri("/login", registered)).toBe(false);
  });
});

describe("withSignedOut", () => {
  it("says what the product may claim, and can take the word away (Stay signed in)", async () => {
    const { withSignedOut } = await import("./logout");
    expect(withSignedOut("https://sign.example.com/login?signed_out=all", "1")).toBe("https://sign.example.com/login?signed_out=1");
    expect(withSignedOut("https://sign.example.com/login?signed_out=all", null)).toBe("https://sign.example.com/login");
    expect(withSignedOut("https://sign.example.com/x/login", "all")).toBe("https://sign.example.com/x/login?signed_out=all");
  });
});
