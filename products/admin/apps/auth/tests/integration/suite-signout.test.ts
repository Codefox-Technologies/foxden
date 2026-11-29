import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Suite sign-out, end to end against a real database (amendment S3 of `docs/assertion-contract.md`).
 *
 * One person, two browsers. Browser A signs into Pampas and Corsac (Corsac at two addresses: two clients for
 * one app), browser B into Pampas. Signing browser A out must tell every address A reached, with A's `sid`, in
 * tokens the SHARED verifier accepts; must burn a sign-in A had not finished; and must not tell anything about
 * browser B. No Admin session is involved: the browser's suite id outlives Admin's 12-hour session, which is
 * what lets a sign-out today reach yesterday's sign-ins.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier, "ascii").digest("base64url") };
}

describe("suite sign-out", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let issuance: typeof import("@/modules/oidc/issuance");
  let logout: typeof import("@/modules/oidc/logout");
  let sessions: typeof import("@/modules/sessions/service");
  let shared: typeof import("@codefox/shared/assertions/client.ts");
  let jwksFetch: typeof fetch;

  const ISSUER = "https://admin.example.com";
  const tag = randomBytes(4).toString("hex");
  const clients = {
    pampas: { id: `test_so_pampas_${tag}`, app: "pampas", redirect: `https://forms-${tag}.test.local/api/auth/codefox/callback` },
    corsac: { id: `test_so_corsac_${tag}`, app: "corsac", redirect: `https://sign-${tag}.test.local/api/auth/codefox/callback` },
    corsac2: { id: `test_so_corsac2_${tag}`, app: "corsac", redirect: `https://sign2-${tag}.test.local/api/auth/codefox/callback` },
  } as const;
  type ClientKey = keyof typeof clients;
  const createdOrgIds: string[] = [];
  let identityId: string;
  let sidA: string;
  let sidB: string;

  beforeAll(async () => {
    process.env.APP_ORIGIN = ISSUER;
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    issuance = await import("@/modules/oidc/issuance");
    logout = await import("@/modules/oidc/logout");
    sessions = await import("@/modules/sessions/service");
    shared = await import("@codefox/shared/assertions/client.ts");
    const { grantApp } = await import("@/modules/grants/service");
    const { encryptSecret, generateToken } = await import("@/common/crypto");
    const { publishedJwks } = await import("@/modules/keys/service");
    jwksFetch = (async () =>
      new Response(JSON.stringify({ keys: await publishedJwks(db) }), {
        headers: { "content-type": "application/jwk-set+json" },
      })) as unknown as typeof fetch;

    const [home] = await db.select({ id: schema.orgs.id }).from(schema.orgs).where(eq(schema.orgs.kind, "home"));
    let homeOrgId = home?.id;
    if (!homeOrgId) {
      homeOrgId = newId("org");
      createdOrgIds.push(homeOrgId);
      await db.insert(schema.orgs).values({ id: homeOrgId, name: "Codefox", kind: "home" });
    }
    identityId = newId("idn");
    await db.insert(schema.identities).values({ id: identityId, email: `${identityId}@test.local`, orgId: homeOrgId });
    for (const app of ["pampas", "corsac"] as const) {
      await grantApp(db, { identityId, app, role: "member", actorIdentityId: null });
    }
    for (const c of Object.values(clients)) {
      await db.insert(schema.oauthClients).values({
        id: c.id,
        app: c.app,
        name: `Test ${c.id}`,
        redirectUris: [c.redirect],
        linkSecretEncrypted: encryptSecret(generateToken(), "link"),
        linkKeyVersion: 1,
      });
    }
    sidA = sessions.browserSid(generateToken());
    sidB = sessions.browserSid(generateToken());
  });

  afterAll(async () => {
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    for (const c of Object.values(clients)) await db.delete(schema.oauthClients).where(eq(schema.oauthClients.id, c.id));
    for (const id of createdOrgIds) await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    await sql.end();
  });

  function mint(key: ClientKey, sid: string, challenge: string) {
    const c = clients[key];
    return issuance.mintAuthCode(db, { clientId: c.id, app: c.app, identityId, redirectUri: c.redirect, codeChallenge: challenge, sid });
  }

  async function signIn(key: ClientKey, sid: string) {
    const { verifier, challenge } = pkce();
    const code = await mint(key, sid, challenge);
    const redeemed = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: clients[key].id });
    if (!redeemed.ok) throw new Error(redeemed.code);
    const verified = await shared
      .createAssertionClient({ issuer: ISSUER, appId: clients[key].app, fetchImpl: jwksFetch })
      .verify(redeemed.assertion);
    if (!verified.ok) throw new Error(verified.code);
    return verified.claims;
  }

  function recorder() {
    const posts: { url: string; token: string }[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      posts.push({ url: String(input), token: new URLSearchParams(String(init?.body)).get("logout_token") ?? "" });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    return { posts, fetchImpl };
  }

  it("tells each product the browser's suite id, and two browsers are two ids", async () => {
    expect((await signIn("pampas", sidA)).sid).toBe(sidA);
    expect((await signIn("pampas", sidB)).sid).toBe(sidB);
    expect(sidA).not.toBe(sidB);
    expect(await logout.identityForSid(db, sidA)).toBe(identityId);
    expect(await logout.identityForSid(db, "never-issued")).toBeNull();
  });

  it("signs out every address that browser reached, and nothing of the other browser", async () => {
    await signIn("corsac", sidA);
    await signIn("corsac2", sidA);
    const { posts, fetchImpl } = recorder();

    const results = await logout.signOutSid(db, sidA, { fetchImpl });
    expect(results.every((r) => r.ok)).toBe(true);
    // Two clients of one app at two origins are both told: two places hold a session.
    expect(posts.map((p) => new URL(p.url).host).sort()).toEqual(
      [`forms-${tag}.test.local`, `sign-${tag}.test.local`, `sign2-${tag}.test.local`].sort(),
    );
    expect(posts.every((p) => p.url.endsWith("/api/auth/codefox/backchannel-logout"))).toBe(true);

    for (const post of posts) {
      const app = post.url.includes("forms-") ? "pampas" : "corsac";
      const checked = await shared.createLogoutTokenVerifier({ issuer: ISSUER, appId: app, fetchImpl: jwksFetch })(post.token);
      expect(checked).toMatchObject({ ok: true, sid: sidA, sub: identityId });
      // A token for one product is no use at another.
      const other = app === "pampas" ? "corsac" : "pampas";
      const cross = await shared.createLogoutTokenVerifier({ issuer: ISSUER, appId: other, fetchImpl: jwksFetch })(post.token);
      expect(cross).toEqual({ ok: false, code: "aud_mismatch" });
    }
    // Browser B's sid was named in none of them.
    expect(posts.some((p) => p.token.includes(sidB))).toBe(false);
  });

  it("burns a sign-in that browser had not finished, so it cannot land after the sign-out", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint("pampas", sidA, challenge);
    await logout.signOutSid(db, sidA, recorder());
    const late = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: clients.pampas.id });
    expect(late).toEqual({ ok: false, code: "code_replayed" });
    // Browser B signs in as before.
    expect((await signIn("pampas", sidB)).sid).toBe(sidB);
  });

  it("says which product could not be reached, and never throws", async () => {
    const results = await logout.signOutSid(db, sidB, {
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED https://forms.test.local/secret-path");
      }) as typeof fetch,
    });
    expect(results).toEqual([{ app: "pampas", ok: false, reason: "unreachable" }]);
  });

  it("sends nothing for a suite id that signed into no product, or none at all", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response(null);
    }) as typeof fetch;
    expect(await logout.signOutSid(db, sessions.browserSid("nothing-here"), { fetchImpl })).toEqual([]);
    expect(await logout.signOutSid(db, "", { fetchImpl })).toEqual([]);
    expect(called).toBe(false);
  });
});
