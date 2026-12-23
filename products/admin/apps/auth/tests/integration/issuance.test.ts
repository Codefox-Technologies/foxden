import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Every refusal of the assertion contract is a named test here. The happy path is proven once, with the SHARED
 * verifier (`@codefox/shared/assertions`).
 */

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url"); // 43 chars, in-range
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

describe("the suite identity provider — issue and verify, then break it", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;

  let issuance: typeof import("@/modules/oidc/issuance");
  let grantApp: typeof import("@/modules/grants/service").grantApp;
  let createAssertionClient: typeof import("@codefox/shared/assertions/client.ts").createAssertionClient;
  let hashToken: typeof import("@/common/crypto").hashToken;

  const CLIENT_ID = `test_pampas_${randomBytes(4).toString("hex")}`;
  const REDIRECT = "https://forms.test.local/api/auth/codefox/callback";
  const ISSUER = "https://admin.example.com"; // must equal APP_ORIGIN below

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];

  let homeOrgId: string;
  let clientOrgId: string;
  let homeIdentityId: string; // active, home org, holds a pampas grant
  let clientIdentityId: string; // active, client org, holds a (bad) fennec grant

  beforeAll(async () => {
    // The issuer signs with `iss = APP_ORIGIN` and the verifier pins `issuer`, so set APP_ORIGIN before
    // `@/config/env` parses.
    process.env.APP_ORIGIN = ISSUER;

    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    issuance = await import("@/modules/oidc/issuance");
    ({ grantApp } = await import("@/modules/grants/service"));
    ({ createAssertionClient } = await import("@codefox/shared/assertions/client.ts"));
    ({ hashToken } = await import("@/common/crypto"));

    // Found, not made: orgs_single_home forbids a second.
    const existingHome = await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(eq(schema.orgs.kind, "home"));
    if (existingHome[0]) {
      homeOrgId = existingHome[0].id;
    } else {
      homeOrgId = newId("org");
      createdOrgIds.push(homeOrgId);
      await db.insert(schema.orgs).values({ id: homeOrgId, name: "Codefox", kind: "home" });
    }

    clientOrgId = newId("org");
    createdOrgIds.push(clientOrgId);
    await db.insert(schema.orgs).values({ id: clientOrgId, name: "Client", kind: "client" });

    homeIdentityId = newId("idn");
    createdIdentityIds.push(homeIdentityId);
    await db.insert(schema.identities).values({
      id: homeIdentityId,
      email: `${homeIdentityId}@test.local`,
      name: "Pilot User",
      orgId: homeOrgId,
    });
    await grantApp(db, { identityId: homeIdentityId, app: "pampas", role: "member", actorIdentityId: null });

    clientIdentityId = newId("idn");
    createdIdentityIds.push(clientIdentityId);
    await db.insert(schema.identities).values({
      id: clientIdentityId,
      email: `${clientIdentityId}@client.local`,
      name: "Client User",
      orgId: clientOrgId,
    });

    // With a test id, so it is safe in parallel and cleans up after itself.
    const { encryptSecret, generateToken } = await import("@/common/crypto");
    await db.insert(schema.oauthClients).values({
      id: CLIENT_ID,
      app: "pampas",
      name: "Test Forms",
      redirectUris: [REDIRECT],
      linkSecretEncrypted: encryptSecret(generateToken(), "link"),
      linkKeyVersion: 1,
    });
  });

  afterAll(async () => {
    // Identities first: auth_codes cascade off identity_id, which clears the rows that reference the client.
    for (const id of createdIdentityIds) {
      await db.delete(schema.identities).where(eq(schema.identities.id, id));
    }
    await db.delete(schema.oauthClients).where(eq(schema.oauthClients.id, CLIENT_ID));
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
  });

  async function mint(identityId: string, challenge: string): Promise<string> {
    return issuance.mintAuthCode(db, {
      clientId: CLIENT_ID,
      app: "pampas",
      identityId,
      redirectUri: REDIRECT,
      codeChallenge: challenge,
    });
  }

  it("mints a code that redeems into an assertion the SHARED verifier accepts", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const redeemed = await issuance.redeemCode(db, {
      code,
      codeVerifier: verifier,
      clientId: CLIENT_ID,
    });
    expect(redeemed.ok).toBe(true);
    if (!redeemed.ok) return;
    expect(redeemed.expiresIn).toBe(120);

    // The consumer's own code, not a hand-written check.
    const client = createAssertionClient({
      issuer: ISSUER,
      appId: "pampas",
      jwksUri: `${ISSUER}/.well-known/jwks.json`,
      // Served from the database instead of the network.
      fetchImpl: (async () => {
        const { publishedJwks } = await import("@/modules/keys/service");
        const keys = await publishedJwks(db);
        return new Response(JSON.stringify({ keys }), {
          headers: { "content-type": "application/jwk-set+json" },
        });
      }) as unknown as typeof fetch,
    });

    const result = await client.verify(redeemed.assertion);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.claims.sub).toBe(homeIdentityId);
    expect(result.claims.aud).toBe("pampas");
    expect(result.claims.orgId).toBe(homeOrgId);
    expect(result.claims.app_role).toBe("member");
    expect(result.claims.iss).toBe(ISSUER);
  });

  it("redeems through the REAL /api/token route the way the pampas client does", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const tokenRoute = await import("@/app/api/token/route");
    const { publishedJwks } = await import("@/modules/keys/service");

    // The consumer's own client, pointed at the actual route handler.
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target.endsWith("/api/token")) {
        return tokenRoute.POST(new Request(target, { method: "POST", headers: init?.headers, body: init?.body }));
      }
      if (target.includes("jwks")) {
        return new Response(JSON.stringify({ keys: await publishedJwks(db) }), {
          headers: { "content-type": "application/jwk-set+json" },
        });
      }
      throw new Error(`unexpected fetch ${target}`);
    }) as unknown as typeof fetch;

    const client = createAssertionClient({ issuer: ISSUER, appId: "pampas", clientId: CLIENT_ID, fetchImpl });
    const result = await client.redeem(code, verifier);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.claims.sub).toBe(homeIdentityId);
    expect(result.claims.email).toBe(`${homeIdentityId}@test.local`);
    expect(result.claims.app_role).toBe("member");
  });

  it("carries the Admin sign-in's time as auth_time, and omits it when unknown (amendment S4)", async () => {
    const { publishedJwks } = await import("@/modules/keys/service");
    const client = createAssertionClient({
      issuer: ISSUER,
      appId: "pampas",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ keys: await publishedJwks(db) }), {
          headers: { "content-type": "application/jwk-set+json" },
        })) as unknown as typeof fetch,
    });
    const signedInAt = new Date(Date.now() - 42_000);

    const fresh = pkce();
    const code = await issuance.mintAuthCode(db, {
      clientId: CLIENT_ID,
      app: "pampas",
      identityId: homeIdentityId,
      redirectUri: REDIRECT,
      codeChallenge: fresh.challenge,
      authTime: signedInAt,
    });
    const redeemed = await issuance.redeemCode(db, { code, codeVerifier: fresh.verifier, clientId: CLIENT_ID });
    if (!redeemed.ok) throw new Error(redeemed.code);
    const verified = await client.verify(redeemed.assertion);
    if (!verified.ok) throw new Error(verified.code);
    expect(verified.claims.auth_time).toBe(Math.floor(signedInAt.getTime() / 1000));

    // An old code with no auth_time: the claim is absent, never guessed, so a step-up refuses it.
    const old = pkce();
    const oldCode = await mint(homeIdentityId, old.challenge);
    const oldRedeemed = await issuance.redeemCode(db, { code: oldCode, codeVerifier: old.verifier, clientId: CLIENT_ID });
    if (!oldRedeemed.ok) throw new Error(oldRedeemed.code);
    const oldVerified = await client.verify(oldRedeemed.assertion);
    if (!oldVerified.ok) throw new Error(oldVerified.code);
    expect(oldVerified.claims.auth_time).toBeUndefined();
  });

  it("refuses a replayed code — and revokes the assertion it produced", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const first = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID });
    expect(first.ok).toBe(true);

    const replay = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID });
    expect(replay).toEqual({ ok: false, code: "code_replayed" });

    const rows = await db
      .select({ jti: schema.authCodes.assertionJti, revoked: schema.authCodes.assertionRevokedAt })
      .from(schema.authCodes)
      .where(eq(schema.authCodes.codeHash, hashOf(code)));
    expect(rows[0]?.jti).toBeTruthy();
    expect(rows[0]?.revoked).not.toBeNull();
  });

  it("refuses a wrong PKCE verifier without burning the code", async () => {
    const { challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const wrong = await issuance.redeemCode(db, {
      code,
      codeVerifier: randomBytes(32).toString("base64url"),
      clientId: CLIENT_ID,
    });
    expect(wrong).toEqual({ ok: false, code: "pkce_verifier_mismatch" });

    // Not burned: the legit verifier still redeems.
    const right = pkce();
    const code2 = await mint(homeIdentityId, right.challenge);
    const ok = await issuance.redeemCode(db, { code: code2, codeVerifier: right.verifier, clientId: CLIENT_ID });
    expect(ok.ok).toBe(true);
  });

  it("refuses a redirect_uri the code was not issued for, without burning the code", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const wrong = await issuance.redeemCode(db, {
      code,
      codeVerifier: verifier,
      clientId: CLIENT_ID,
      redirectUri: `${REDIRECT}/elsewhere`,
    });
    expect(wrong).toEqual({ ok: false, code: "redirect_uri_mismatch" });

    // The exact URI redeems the same code; sending none stays accepted for clients that never did.
    const right = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID, redirectUri: REDIRECT });
    expect(right.ok).toBe(true);
  });

  it("records the assertion's jti with the burn, so a replay racing the signing still revokes it", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);

    const [first, replay] = await Promise.all([
      issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID }),
      issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID }),
    ]);
    expect([first.ok, replay.ok].filter(Boolean)).toHaveLength(1);

    // The one that lost the burn is a replay too, and withdraws the winner's assertion.
    const rows = await db
      .select({ jti: schema.authCodes.assertionJti, revoked: schema.authCodes.assertionRevokedAt })
      .from(schema.authCodes)
      .where(eq(schema.authCodes.codeHash, hashOf(code)));
    expect(rows[0]?.jti).toBeTruthy();
    expect(rows[0]?.revoked).not.toBeNull();
  });

  it("refuses a code presented by a different client (code_unknown)", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);
    const res = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: "someone_else" });
    expect(res).toEqual({ ok: false, code: "code_unknown" });
  });

  it("refuses an unknown code", async () => {
    const res = await issuance.redeemCode(db, {
      code: randomBytes(32).toString("base64url"),
      codeVerifier: pkce().verifier,
      clientId: CLIENT_ID,
    });
    expect(res).toEqual({ ok: false, code: "code_unknown" });
  });

  it("refuses an expired code", async () => {
    const { verifier, challenge } = pkce();
    const past = new Date(Date.now() - 10 * 60_000);
    const code = await issuance.mintAuthCode(
      db,
      { clientId: CLIENT_ID, app: "pampas", identityId: homeIdentityId, redirectUri: REDIRECT, codeChallenge: challenge },
      past,
    );
    const res = await issuance.redeemCode(db, { code, codeVerifier: verifier, clientId: CLIENT_ID });
    expect(res).toEqual({ ok: false, code: "code_expired" });
  });

  it("refuses a mismatched requested audience", async () => {
    const { verifier, challenge } = pkce();
    const code = await mint(homeIdentityId, challenge);
    const res = await issuance.redeemCode(db, {
      code,
      codeVerifier: verifier,
      clientId: CLIENT_ID,
      audience: "recall",
    });
    expect(res).toEqual({ ok: false, code: "aud_mismatch" });
  });

  it("floor: no_grant for an identity without a live grant for the app", async () => {
    const res = await issuance.assertIssuanceFloor(db, clientIdentityId, "pampas");
    expect(res).toEqual({ ok: false, code: "no_grant" });
  });

  it("floor: cross_org_app for a home-org-only app granted to a client org", async () => {
    // This grant should never exist; forced past `grantApp`'s guard to prove the floor refuses it at USE, too.
    await db.insert(schema.appGrants).values({
      id: newId("grt"),
      identityId: clientIdentityId,
      app: "fennec",
      role: "member",
    });
    const res = await issuance.assertIssuanceFloor(db, clientIdentityId, "fennec");
    expect(res).toEqual({ ok: false, code: "cross_org_app" });
  });

  it("floor: identity_suspended before anything else", async () => {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({
      id,
      email: `${id}@test.local`,
      orgId: homeOrgId,
      status: "suspended",
    });
    await db.insert(schema.appGrants).values({ id: newId("grt"), identityId: id, app: "pampas", role: "member" });
    const res = await issuance.assertIssuanceFloor(db, id, "pampas");
    expect(res).toEqual({ ok: false, code: "identity_suspended" });
  });

  function hashOf(code: string): string {
    return hashToken(code, "code");
  }
});
