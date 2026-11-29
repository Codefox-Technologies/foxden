import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { GOOGLE_DIRECTORY_SCOPES, googleServiceAccountToken, readGoogleDirectory } from "../src/directory/index.ts";

const API = "https://admin.googleapis.com/admin/directory/v1";

function fakeFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const impl = (async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    if (!(url in routes)) return new Response(JSON.stringify({ error: { code: 404, status: "NOT_FOUND" } }), { status: 404 });
    return new Response(JSON.stringify(routes[url]), { status: 200 });
  }) as typeof fetch;
  return { impl, calls };
}

const users = (page?: string) =>
  `${API}/users?customer=my_customer&maxResults=500&projection=basic${page ? `&pageToken=${page}` : ""}`;
const groups = `${API}/groups?customer=my_customer&maxResults=200`;
const members = (id: string) => `${API}/groups/${id}/members?maxResults=200`;
const domains = `${API}/customer/my_customer/domains`;

describe("readGoogleDirectory", () => {
  it("paginates with pageToken, expands nested and cyclic groups, and reads verified domains", async () => {
    const { impl } = fakeFetch({
      [users()]: {
        users: [
          { id: "1", primaryEmail: "Ada@Acme.com", name: { fullName: "Ada L" }, suspended: false, customerId: "C0abc" },
          { id: "2", primaryEmail: "bob@acme.com", name: { fullName: "Bob" }, suspended: true, customerId: "C0abc" },
        ],
        nextPageToken: "p2",
      },
      [users("p2")]: {
        users: [{ id: "3", primaryEmail: "cy@acme.com", name: { fullName: "Cy" }, archived: true, customerId: "C0abc" }],
      },
      [groups]: { groups: [{ id: "gA", name: "A" }, { id: "gB", name: "B" }] },
      // A contains Ada and B; B contains Bob and A (a cycle) and an outsider.
      [members("gA")]: { members: [{ id: "1", type: "USER" }, { id: "gB", type: "GROUP" }], nextPageToken: "m2" },
      [`${members("gA")}&pageToken=m2`]: { members: [{ id: "gC", type: "GROUP" }] },
      [members("gB")]: { members: [{ id: "2", type: "USER" }, { id: "gA", type: "GROUP" }, { id: "x9", type: "USER" }] },
      // gC is not in the group listing (e.g. another customer's), but it is expanded.
      [members("gC")]: { members: [{ id: "3", type: "USER" }] },
      [domains]: {
        domains: [
          { domainName: "Acme.com", verified: true },
          { domainName: "pending.acme.io", verified: false },
        ],
      },
    });

    const snap = await readGoogleDirectory({ accessToken: async () => "tok", fetchImpl: impl });
    expect(snap.provider).toBe("google");
    expect(snap.tenantId).toBe("C0abc");
    expect(snap.verifiedDomains).toEqual(["acme.com"]);
    expect(snap.users).toEqual([
      { subject: "1", email: "ada@acme.com", name: "Ada L", active: true },
      { subject: "2", email: "bob@acme.com", name: "Bob", active: false },
      { subject: "3", email: "cy@acme.com", name: "Cy", active: false },
    ]);
    const byId = Object.fromEntries(snap.groups.map((g) => [g.id, [...g.memberSubjects].sort()]));
    expect(byId).toEqual({ gA: ["1", "2", "3"], gB: ["1", "2", "3"] });
  });

  it("expands a CUSTOMER member to everyone in the account", async () => {
    const { impl } = fakeFetch({
      [users()]: { users: [{ id: "1", primaryEmail: "a@acme.com", customerId: "C1" }, { id: "2", primaryEmail: "b@acme.com", customerId: "C1" }] },
      [groups]: { groups: [{ id: "all", name: "Everyone" }] },
      [members("all")]: { members: [{ id: "C1", type: "CUSTOMER" }] },
      [domains]: { domains: [] },
    });
    const snap = await readGoogleDirectory({ accessToken: async () => "tok", fetchImpl: impl });
    expect(snap.groups[0]!.memberSubjects.sort()).toEqual(["1", "2"]);
  });
});

describe("googleServiceAccountToken", () => {
  it("signs a JWT bearer assertion that impersonates the subject", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    let posted: URLSearchParams | null = null;
    let postedTo = "";
    const impl = (async (input: string | URL, init?: RequestInit) => {
      postedTo = String(input);
      posted = new URLSearchParams(String(init?.body));
      return new Response(JSON.stringify({ access_token: "ya29.x", expires_in: 3599 }));
    }) as typeof fetch;

    const token = await googleServiceAccountToken({
      key: { client_email: "sync@proj.iam.gserviceaccount.com", private_key: pem },
      subject: "admin@acme.com",
      scopes: GOOGLE_DIRECTORY_SCOPES,
      fetchImpl: impl,
      now: new Date("2026-09-29T12:00:00Z"),
    });
    expect(token).toBe("ya29.x");
    expect(postedTo).toBe("https://oauth2.googleapis.com/token");
    expect(posted!.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const [header, payload, signature] = posted!.get("assertion")!.split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(createPublicKey(publicKey.export({ type: "spki", format: "pem" })), signature!, "base64url");
    expect(verified).toBe(true);
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const iat = Date.parse("2026-09-29T12:00:00Z") / 1000;
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toEqual({
      iss: "sync@proj.iam.gserviceaccount.com",
      sub: "admin@acme.com",
      scope: GOOGLE_DIRECTORY_SCOPES.join(" "),
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    });
  });

  it("surfaces Google's error code when delegation is not granted", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const impl = (async () =>
      new Response(JSON.stringify({ error: "unauthorized_client", error_description: "Client is unauthorized" }), {
        status: 401,
      })) as typeof fetch;
    await expect(
      googleServiceAccountToken({
        key: { client_email: "s@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() },
        subject: "admin@acme.com",
        scopes: GOOGLE_DIRECTORY_SCOPES,
        fetchImpl: impl,
      }),
    ).rejects.toThrow("google service account token failed: HTTP 401 (unauthorized_client)");
  });
});
