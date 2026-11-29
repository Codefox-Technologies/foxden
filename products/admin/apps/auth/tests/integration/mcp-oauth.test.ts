import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { pkceS256 } from "@codefox/shared/mcp/oauth.ts";
import { newId } from "@/common/ids";

/**
 * The MCP OAuth store adapter and the token's shape against real Postgres —
 * what the in-memory store in the route tests cannot see:
 *
 * 1. **Single-use is the database's guarded UPDATE**, so a replayed code
 *    fails even through a second service instance (a second process).
 * 2. **A CIMD client is written through by upsert**, so a re-fetch with a
 *    changed name updates the row instead of failing on the primary key.
 * 3. **The token is an ordinary `cfs_` key** that `authenticateSuiteKey`
 *    resolves (the console's own `cfa_` keys were retired), and
 *    a person with no live app grant is refused a key outright.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

const HOSTED = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function docFetch(name: string): typeof fetch {
  return (async () =>
    new Response(JSON.stringify({ client_id: HOSTED, client_name: name, redirect_uris: [CALLBACK] }), {
      status: 200,
    })) as unknown as typeof fetch;
}

describe("mcp oauth store", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let oauth: typeof import("@/modules/mcp-oauth/service");
  let keys: typeof import("@/modules/mcp-keys/service");

  const orgId = newId("org");
  const admin = newId("idn");
  const outsider = newId("idn");

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    oauth = await import("@/modules/mcp-oauth/service");
    keys = await import("@/modules/mcp-keys/service");

    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values([
      { id: admin, email: `${admin}@test.local`, orgId },
      { id: outsider, email: `${outsider}@test.local`, orgId },
    ]);
    // A raw insert on purpose: `grantApp` refuses `management` outside the
    // home org, and this suite must not touch the real home org's rows.
    await db.insert(schema.appGrants).values({
      id: newId("grt"),
      identityId: admin,
      app: "management",
      role: "member",
      grantedBy: admin,
    });
  });

  afterAll(async () => {
    await db.delete(schema.mcpOauthClients).where(eq(schema.mcpOauthClients.clientId, HOSTED));
    await db.delete(schema.mcpOauthClients).where(eq(schema.mcpOauthClients.manual, true));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.actorIdentityId, admin)).catch(() => {});
    await db.delete(schema.mcpApiKeys).where(eq(schema.mcpApiKeys.identityId, admin));
    await db.delete(schema.appGrants).where(eq(schema.appGrants.identityId, admin));
    await db.delete(schema.identities).where(eq(schema.identities.orgId, orgId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });

  it("writes a CIMD client through, and a re-fetch updates it", async () => {
    const first = oauth.createMcpOAuth(db, { fetch: docFetch("Claude") });
    expect((await first.getClient(HOSTED))?.clientName).toBe("Claude");
    const second = oauth.createMcpOAuth(db, { fetch: docFetch("Claude AI") });
    expect((await second.getClient(HOSTED))?.clientName).toBe("Claude AI");
    const rows = await db
      .select()
      .from(schema.mcpOauthClients)
      .where(eq(schema.mcpOauthClients.clientId, HOSTED));
    expect(rows).toHaveLength(1);
  });

  it("burns a code once, across two service instances", async () => {
    const a = oauth.createMcpOAuth(db, { fetch: docFetch("Claude") });
    const b = oauth.createMcpOAuth(db, { fetch: docFetch("Claude") });
    await a.getClient(HOSTED);
    const verifier = "v".repeat(64);
    const code = await a.issueAuthCode({
      clientId: HOSTED,
      userId: admin,
      redirectUri: CALLBACK,
      codeChallenge: pkceS256(verifier),
    });
    const redeem = { code, clientId: HOSTED, redirectUri: CALLBACK, codeVerifier: verifier };
    // The shared store reads the consented scope back with the code (none was asked for here).
    expect(await a.consumeAuthCode(redeem)).toEqual({ userId: admin, scope: null });
    await expect(b.consumeAuthCode(redeem)).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("mints a cfs_ key that the gateway authenticates as the holder", async () => {
    const token = await oauth.issueOAuthSuiteKey(db, { identityId: admin, clientName: "Claude (claude.ai)" });
    expect(token.startsWith("cfs_")).toBe(true);
    const caller = await keys.authenticateSuiteKey(db, token);
    expect(caller).toMatchObject({ identityId: admin, orgId });
    const listed = await keys.listMcpKeys(db, admin);
    expect(listed.some((k) => k.label === "OAuth · Claude (claude.ai)")).toBe(true);
  });

  it("refuses a key to an identity with no live app grant", async () => {
    expect(await keys.maySuiteConnect(db, outsider)).toBe(false);
    await expect(
      oauth.issueOAuthSuiteKey(db, { identityId: outsider, clientName: "Claude" }),
    ).rejects.toBeInstanceOf(keys.McpKeyRefused);
  });

  describe("clients made by hand (migration 0022)", () => {
    it("stores a confidential client's secret only as its sha256, stamped manual and audited", async () => {
      const created = await oauth.createManualOAuthClient(db, {
        clientName: "Ops Claude",
        redirectUris: [CALLBACK],
        confidential: true,
        actorIdentityId: admin,
      });
      expect(created.clientSecret).toMatch(/^mcps_/);
      const [row] = await db
        .select()
        .from(schema.mcpOauthClients)
        .where(eq(schema.mcpOauthClients.clientId, created.clientId));
      expect(row).toMatchObject({ manual: true, secretHash: sha256Hex(created.clientSecret!) });
      const audit = await db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.entityId, created.clientId));
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: "mcp_oauth_client.created", actorIdentityId: admin });
      expect(JSON.stringify(audit[0]!.after)).not.toContain(created.clientSecret!);

      // The shared grant, through Admin's store, now demands the secret.
      const svc = oauth.createMcpOAuth(db);
      await expect(svc.authenticateClient(created.clientId, undefined)).rejects.toMatchObject({ code: "invalid_client" });
      await expect(svc.authenticateClient(created.clientId, "mcps_wrong")).rejects.toMatchObject({ code: "invalid_client" });
      expect((await svc.authenticateClient(created.clientId, created.clientSecret!)).clientName).toBe("Ops Claude");
    });

    it("keeps a public hand-made client public, and lists only hand-made rows", async () => {
      const created = await oauth.createManualOAuthClient(db, {
        clientName: "Public Claude",
        redirectUris: [CALLBACK],
        confidential: false,
        actorIdentityId: admin,
      });
      expect(created.clientSecret).toBeNull();
      const svc = oauth.createMcpOAuth(db, { fetch: docFetch("Claude") });
      const client = await svc.authenticateClient(created.clientId, undefined);
      expect(client).not.toHaveProperty("secretHash");
      // A CIMD client is public and written by upsert, which never touches `manual`.
      await svc.getClient(HOSTED);
      const listed = await oauth.listManualOAuthClients(db);
      const ids = listed.map((c) => c.clientId);
      expect(ids).toContain(created.clientId);
      expect(ids).not.toContain(HOSTED);
      expect(listed.find((c) => c.clientId === created.clientId)?.confidential).toBe(false);
      expect(listed.find((c) => c.clientName === "Ops Claude")?.confidential).toBe(true);
    });

    it("refuses a redirect URI no client uses (remote http), writing nothing", async () => {
      const before = (await oauth.listManualOAuthClients(db)).length;
      await expect(
        oauth.createManualOAuthClient(db, {
          clientName: "Evil",
          redirectUris: ["http://evil.example/cb"],
          confidential: true,
          actorIdentityId: admin,
        }),
      ).rejects.toMatchObject({ code: "invalid_redirect_uri" });
      expect(await oauth.listManualOAuthClients(db)).toHaveLength(before);
    });

    it("deletes a hand-made client with its pending codes, audited; never a CIMD row", async () => {
      const created = await oauth.createManualOAuthClient(db, {
        clientName: "Doomed",
        redirectUris: [CALLBACK],
        confidential: true,
        actorIdentityId: admin,
      });
      const svc = oauth.createMcpOAuth(db);
      await svc.issueAuthCode({
        clientId: created.clientId,
        userId: admin,
        redirectUri: CALLBACK,
        codeChallenge: pkceS256("v".repeat(64)),
      });
      expect(await oauth.deleteManualOAuthClient(db, { clientId: created.clientId, actorIdentityId: admin })).toBe(true);
      expect(
        await db.select().from(schema.mcpOauthCodes).where(eq(schema.mcpOauthCodes.clientId, created.clientId)),
      ).toHaveLength(0);
      const audit = await db
        .select()
        .from(schema.auditLog)
        .where(eq(schema.auditLog.entityId, created.clientId));
      expect(audit.map((r) => r.action).sort()).toEqual(["mcp_oauth_client.created", "mcp_oauth_client.deleted"]);
      expect(await oauth.deleteManualOAuthClient(db, { clientId: created.clientId, actorIdentityId: admin })).toBe(false);
      expect(await oauth.deleteManualOAuthClient(db, { clientId: HOSTED, actorIdentityId: admin })).toBe(false);
      expect(await svc.getClient(HOSTED)).not.toBeNull();
    });
  });
});
