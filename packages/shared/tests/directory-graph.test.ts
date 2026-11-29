import { describe, expect, it } from "vitest";
import {
  DirectoryReadError,
  entraAdminConsentUrl,
  parseEntraAdminConsentCallback,
  readEntraDirectory,
} from "../src/directory/index.ts";

const TENANT = "11111111-2222-3333-4444-555555555555";
const G = "https://graph.microsoft.com";

/** A fetch that answers from a url → body table and records every request. */
function fakeFetch(routes: Record<string, unknown>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (!(url in routes)) return new Response(JSON.stringify({ error: { code: "Request_ResourceNotFound" } }), { status: 404 });
    return new Response(JSON.stringify(routes[url]), { status: 200 });
  }) as typeof fetch;
  return { impl, calls };
}

const TOKEN_URL = `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`;
const USERS = `${G}/v1.0/users?$select=id,displayName,mail,userPrincipalName,accountEnabled,userType&$top=999`;
const GROUPS = `${G}/v1.0/groups?$select=id,displayName&$top=999`;
const members = (id: string) => `${G}/v1.0/groups/${id}/transitiveMembers/microsoft.graph.user?$select=id&$top=999`;
const ORG = `${G}/v1.0/organization?$select=verifiedDomains`;

function directory(overrides: Record<string, unknown> = {}) {
  return {
    [TOKEN_URL]: { access_token: "app-token", token_type: "Bearer" },
    [USERS]: {
      value: [
        { id: "u1", displayName: "Ada", mail: " Ada@Acme.com ", userPrincipalName: "ada@acme.onmicrosoft.com", accountEnabled: true, userType: "Member" },
        { id: "g1", displayName: "Guest", mail: "guest@other.com", userPrincipalName: "guest_other.com#EXT#@acme.onmicrosoft.com", accountEnabled: true, userType: "Guest" },
      ],
      "@odata.nextLink": `${G}/v1.0/users?$skiptoken=page2`,
    },
    [`${G}/v1.0/users?$skiptoken=page2`]: {
      value: [{ id: "u2", displayName: "Bob", mail: null, userPrincipalName: "bob@acme.com", accountEnabled: false, userType: "Member" }],
    },
    [GROUPS]: { value: [{ id: "grp1", displayName: "Engineering" }] },
    [members("grp1")]: {
      value: [{ id: "u1" }],
      "@odata.nextLink": `${G}/v1.0/groups/grp1/transitiveMembers/microsoft.graph.user?$skiptoken=m2`,
    },
    [`${G}/v1.0/groups/grp1/transitiveMembers/microsoft.graph.user?$skiptoken=m2`]: { value: [{ id: "u2" }, { id: "g1" }] },
    [ORG]: { value: [{ verifiedDomains: [{ name: "Acme.com" }, { name: "acme.onmicrosoft.com" }] }] },
    ...overrides,
  };
}

describe("readEntraDirectory", () => {
  it("follows nextLink, keeps members only, and reads verified domains", async () => {
    const { impl, calls } = fakeFetch(directory());
    const snap = await readEntraDirectory({ tenantId: TENANT, clientId: "cid", clientSecret: "sec", fetchImpl: impl });

    expect(snap).toEqual({
      provider: "entra",
      tenantId: TENANT,
      verifiedDomains: ["acme.com", "acme.onmicrosoft.com"],
      users: [
        { subject: "u1", email: "ada@acme.com", name: "Ada", active: true },
        // No mail: the UPN is the address. Disabled: inactive.
        { subject: "u2", email: "bob@acme.com", name: "Bob", active: false },
      ],
      // The guest is a transitive member but not a directory user here.
      groups: [{ id: "grp1", name: "Engineering", memberSubjects: ["u1", "u2"] }],
    });

    const token = calls[0]!;
    expect(token.url).toBe(TOKEN_URL);
    const form = new URLSearchParams(String(token.init?.body));
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("scope")).toBe("https://graph.microsoft.com/.default");
    for (const c of calls.slice(1)) {
      expect((c.init?.headers as Record<string, string>).authorization).toBe("Bearer app-token");
    }
  });

  it("refuses a nextLink that would carry the token off Graph", async () => {
    const { impl, calls } = fakeFetch(
      directory({ [USERS]: { value: [], "@odata.nextLink": "https://evil.example/steal" } }),
    );
    await expect(
      readEntraDirectory({ tenantId: TENANT, clientId: "cid", clientSecret: "sec", fetchImpl: impl }),
    ).rejects.toThrow(/next link leaves/);
    expect(calls.some((c) => c.url.startsWith("https://evil.example"))).toBe(false);
  });

  it("refuses a tenant id that is not a GUID before any request (path injection)", async () => {
    const { impl, calls } = fakeFetch({});
    await expect(
      readEntraDirectory({ tenantId: "../common", clientId: "cid", clientSecret: "sec", fetchImpl: impl }),
    ).rejects.toThrow(/GUID/);
    expect(calls).toHaveLength(0);
  });

  it("reports a Graph refusal by status and code, never by body", async () => {
    const impl = (async (input: string | URL) =>
      String(input) === TOKEN_URL
        ? new Response(JSON.stringify({ access_token: "t" }))
        : new Response(
            JSON.stringify({ error: { code: "Authorization_RequestDenied", message: "ada@acme.com lacks rights" } }),
            { status: 403 },
          )) as typeof fetch;
    const err = await readEntraDirectory({ tenantId: TENANT, clientId: "c", clientSecret: "s", fetchImpl: impl }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DirectoryReadError);
    expect((err as DirectoryReadError).status).toBe(403);
    expect((err as DirectoryReadError).code).toBe("Authorization_RequestDenied");
    expect((err as Error).message).not.toContain("ada@");
  });
});

describe("admin consent", () => {
  it("builds the consent URL for a known tenant or for any organization", () => {
    const url = new URL(entraAdminConsentUrl({ clientId: "cid", redirectUri: "https://admin.example/cb", state: "st", tenantId: TENANT }));
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/v2.0/adminconsent`);
    expect(url.searchParams.get("client_id")).toBe("cid");
    expect(url.searchParams.get("redirect_uri")).toBe("https://admin.example/cb");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("scope")).toBe("https://graph.microsoft.com/.default");

    const any = new URL(entraAdminConsentUrl({ clientId: "cid", redirectUri: "https://admin.example/cb", state: "st" }));
    expect(any.pathname).toBe("/organizations/v2.0/adminconsent");
  });

  it("parses a granted callback", () => {
    const res = parseEntraAdminConsentCallback(
      new URLSearchParams({ tenant: TENANT.toUpperCase(), admin_consent: "True", state: "st" }),
    );
    expect(res).toEqual({ ok: true, tenantId: TENANT, state: "st" });
  });

  it("parses Microsoft's error, dropping the free-text description", () => {
    const res = parseEntraAdminConsentCallback(
      new URLSearchParams({ error: "access_denied", error_description: "AADSTS65004: User declined", state: "st" }),
    );
    expect(res).toEqual({ ok: false, error: "access_denied", state: "st" });
  });

  it("refuses a callback that is neither a grant nor an error", () => {
    for (const params of <Record<string, string>[]>[
      { tenant: TENANT, admin_consent: "False", state: "st" },
      { tenant: "not-a-guid", admin_consent: "True", state: "st" },
      { tenant: TENANT, admin_consent: "True" },
      { error: "<script>", state: "st" },
    ]) {
      const res = parseEntraAdminConsentCallback(new URLSearchParams(params));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toBe("invalid_callback");
    }
  });
});
