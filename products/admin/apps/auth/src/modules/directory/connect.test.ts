import { describe, expect, it, vi } from "vitest";
import { completeEntraConnect, completeGoogleConnect, unpackDirectoryState } from "./connect";
import { DirectoryRefused } from "./service";

/**
 * The connect callbacks' decisions, attack by attack. Each refusal must happen
 * before `connect` runs — a refused callback that still wrote a connection
 * would be a directory attached to an org by whoever could forge a redirect.
 */

vi.mock("@/db/client", () => ({ db: {} }));

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-8888-7777-6666-555555555555";
const owner = { identityId: "idn_owner" };
const stored = (provider: "entra" | "google") => ({ state: "s-123", provider, orgId: "org_acme" });

const entraParams = (over: Record<string, string> = {}) =>
  new URLSearchParams({ admin_consent: "True", tenant: TENANT, state: "s-123", ...over });

describe("the Entra admin-consent callback", () => {
  const config = { allowedTenants: [TENANT] };

  it("connects an allowed tenant for the org the flow started with", async () => {
    const connect = vi.fn(async () => undefined);
    const path = await completeEntraConnect({ params: entraParams(), stored: stored("entra"), owner, config }, connect);
    expect(connect).toHaveBeenCalledWith("org_acme", TENANT, "idn_owner");
    expect(path).toBe("/directory?org=org_acme&connected=entra");
  });

  it("refuses a forged tenant outside ENTRA_ALLOWED_TENANTS", async () => {
    const connect = vi.fn();
    const path = await completeEntraConnect(
      { params: entraParams({ tenant: OTHER_TENANT }), stored: stored("entra"), owner, config },
      connect,
    );
    expect(connect).not.toHaveBeenCalled();
    expect(path).toContain("error=tenant_not_allowed");
  });

  it("with no ENTRA_ALLOWED_TENANTS, connects whichever tenant the Owner consented with, as Google does", async () => {
    const connect = vi.fn(async () => undefined);
    const path = await completeEntraConnect(
      { params: entraParams({ tenant: OTHER_TENANT }), stored: stored("entra"), owner, config: { allowedTenants: [] } },
      connect,
    );
    expect(connect).toHaveBeenCalledWith("org_acme", OTHER_TENANT, "idn_owner");
    expect(path).toBe("/directory?org=org_acme&connected=entra");
  });

  it("refuses without an owner session, whatever the cookie says", async () => {
    const connect = vi.fn();
    const path = await completeEntraConnect({ params: entraParams(), stored: stored("entra"), owner: null, config }, connect);
    expect(connect).not.toHaveBeenCalled();
    expect(path).toBe("/?denied=owner_required");
  });

  it("refuses a state that does not match the cookie (login-CSRF shape)", async () => {
    const connect = vi.fn();
    const path = await completeEntraConnect(
      { params: entraParams({ state: "attacker" }), stored: stored("entra"), owner, config },
      connect,
    );
    expect(connect).not.toHaveBeenCalled();
    expect(path).toContain("error=state_mismatch");
  });

  it("refuses with no cookie at all, and a cookie minted for the other provider", async () => {
    const connect = vi.fn();
    expect(await completeEntraConnect({ params: entraParams(), stored: null, owner, config }, connect)).toContain(
      "error=state_mismatch",
    );
    expect(
      await completeEntraConnect({ params: entraParams(), stored: stored("google"), owner, config }, connect),
    ).toContain("error=state_mismatch");
    expect(connect).not.toHaveBeenCalled();
  });

  it("passes Microsoft's refusal code through, never its free text", async () => {
    const connect = vi.fn();
    const path = await completeEntraConnect(
      {
        params: new URLSearchParams({ error: "access_denied", error_description: "<script>", state: "s-123" }),
        stored: stored("entra"),
        owner,
        config,
      },
      connect,
    );
    expect(path).toBe("/directory?org=org_acme&error=access_denied");
    expect(connect).not.toHaveBeenCalled();
  });

  it("turns a service refusal into a code", async () => {
    const path = await completeEntraConnect({ params: entraParams(), stored: stored("entra"), owner, config }, async () => {
      throw new DirectoryRefused("already_connected", "x");
    });
    expect(path).toContain("error=already_connected");
  });
});

describe("the Google consent callback", () => {
  const params = (over: Record<string, string> = {}) => new URLSearchParams({ code: "c-1", state: "s-123", ...over });

  it("hands the code to connect for the started org", async () => {
    const connect = vi.fn(async () => undefined);
    const path = await completeGoogleConnect({ params: params(), stored: stored("google"), owner, configured: true }, connect);
    expect(connect).toHaveBeenCalledWith("org_acme", "c-1", "idn_owner");
    expect(path).toBe("/directory?org=org_acme&connected=google");
  });

  it("refuses a state mismatch and a missing owner before exchanging anything", async () => {
    const connect = vi.fn();
    expect(
      await completeGoogleConnect({ params: params({ state: "x" }), stored: stored("google"), owner, configured: true }, connect),
    ).toContain("error=state_mismatch");
    expect(
      await completeGoogleConnect({ params: params(), stored: stored("google"), owner: null, configured: true }, connect),
    ).toBe("/?denied=owner_required");
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("the state cookie", () => {
  it("refuses anything but three well-formed fields", () => {
    expect(unpackDirectoryState(JSON.stringify({ state: null, provider: "entra", orgId: "org_a" }))).toBeNull();
    expect(unpackDirectoryState(JSON.stringify({ state: "s", provider: "okta", orgId: "org_a" }))).toBeNull();
    expect(unpackDirectoryState(JSON.stringify({ state: "s", provider: "entra", orgId: "../x" }))).toBeNull();
    expect(unpackDirectoryState("not json")).toBeNull();
    expect(unpackDirectoryState(JSON.stringify({ state: "s", provider: "entra", orgId: "org_a" }))).toEqual({
      state: "s",
      provider: "entra",
      orgId: "org_a",
    });
  });
});
