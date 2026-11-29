import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * The unattended sign-in for agents (the `client_credentials` grant at
 * `/api/oauth/token`, migration 0038) and expiring keys, against real Postgres.
 *
 * The attacks it names: a person's client (hand-made confidential, public) can
 * never use the grant; a client bound to nobody cannot; a wrong or missing
 * secret is refused before anything about the agent is learned; a suspended
 * agent, a suspended organisation and an agent with no grant get no token and
 * leave no key row behind; a token and a key stop working at their expiry on
 * every path that checks a key; a binding forced onto a person is still
 * refused at the mint.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("agent client_credentials and expiring keys", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let keys: typeof import("@/modules/mcp-keys/service");
  let oauth: typeof import("@/modules/mcp-oauth/service");
  let tokenRoute: typeof import("@/app/api/oauth/token/route");

  const orgId = newId("org");
  const sleepyOrgId = newId("org");
  const owner = newId("idn");
  const person = newId("idn");
  const agent = newId("idn");
  const ungranted = newId("idn");
  const sleepyAgent = newId("idn");
  const allIdentities = [owner, person, agent, ungranted, sleepyAgent];

  async function grant(identityId: string, app = "fennec") {
    await db
      .insert(schema.appGrants)
      .values({ id: newId("grt"), identityId, app: app as "fennec", role: "member", grantedBy: owner });
  }

  function tokenRequest(fields: Record<string, string>, headers: Record<string, string> = {}) {
    return tokenRoute.POST(
      new Request("http://localhost/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body: new URLSearchParams(fields),
      }),
    );
  }

  const basic = (id: string, secret: string) => ({
    authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`,
  });

  async function keyRows(identityId: string) {
    return db.select().from(schema.mcpApiKeys).where(orm.eq(schema.mcpApiKeys.identityId, identityId));
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    keys = await import("@/modules/mcp-keys/service");
    oauth = await import("@/modules/mcp-oauth/service");
    tokenRoute = await import("@/app/api/oauth/token/route");

    await db.insert(schema.orgs).values([
      { id: orgId, name: `Org ${orgId}`, kind: "client" },
      { id: sleepyOrgId, name: `Org ${sleepyOrgId}`, kind: "client" },
    ]);
    await db.insert(schema.identities).values([
      { id: owner, email: `${owner}@test.local`, orgId },
      { id: person, email: `${person}@test.local`, orgId },
      { id: agent, email: `${agent}@agents.test.local`, name: "Fox", orgId, kind: "agent" },
      { id: ungranted, email: `${ungranted}@agents.test.local`, orgId, kind: "agent" },
      { id: sleepyAgent, email: `${sleepyAgent}@agents.test.local`, orgId: sleepyOrgId, kind: "agent" },
    ]);
    await grant(agent);
    await grant(person);
    await grant(sleepyAgent);
  }, 30_000);

  afterAll(async () => {
    for (const id of allIdentities) {
      await db.delete(schema.auditLog).where(orm.eq(schema.auditLog.actorIdentityId, id)).catch(() => {});
      await db.delete(schema.mcpApiKeys).where(orm.eq(schema.mcpApiKeys.identityId, id));
      await db.delete(schema.mcpOauthClients).where(orm.eq(schema.mcpOauthClients.agentIdentityId, id));
      await db.delete(schema.appGrants).where(orm.eq(schema.appGrants.identityId, id));
    }
    await db.delete(schema.identities).where(orm.inArray(schema.identities.orgId, [orgId, sleepyOrgId]));
    await db.delete(schema.orgs).where(orm.inArray(schema.orgs.id, [orgId, sleepyOrgId]));
    await sql.end();
  });

  describe("the grant", () => {
    it("gives an agent's client a short-lived suite token that carries the agent and expires", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      expect(made.clientSecret.startsWith("mcps_")).toBe(true);

      const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.json();
      expect(body).toMatchObject({ token_type: "Bearer", scope: "suite", expires_in: 3600 });
      expect(body.access_token.startsWith("cfs_")).toBe(true);
      expect(body.refresh_token).toBeUndefined();

      const caller = await keys.authenticateSuiteKey(db, body.access_token);
      expect(caller).toMatchObject({ identityId: agent, orgId });
      const [row] = (await keyRows(agent)).filter((k) => k.label.startsWith("OAuth"));
      expect(row!.expiresAt!.getTime() - Date.now()).toBeGreaterThan(3_500_000);
      expect(row!.expiresAt!.getTime() - Date.now()).toBeLessThan(3_700_000);
      // The secret never reaches the database.
      const [client] = await db
        .select()
        .from(schema.mcpOauthClients)
        .where(orm.eq(schema.mcpOauthClients.clientId, made.clientId));
      expect(JSON.stringify(client)).not.toContain(made.clientSecret);
      expect(client!.redirectUris).toEqual([]);
    });

    it("accepts the secret in the form too, and refuses both methods at once", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      const ok = await tokenRequest({
        grant_type: "client_credentials",
        client_id: made.clientId,
        client_secret: made.clientSecret,
      });
      expect(ok.status).toBe(200);
      const both = await tokenRequest(
        { grant_type: "client_credentials", client_id: made.clientId, client_secret: made.clientSecret },
        basic(made.clientId, made.clientSecret),
      );
      expect(both.status).toBe(400);
      expect((await both.json()).error).toBe("invalid_request");
    });

    it("refuses a wrong or missing secret with 401 and issues nothing", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      const before = (await keyRows(agent)).length;
      for (const headers of [basic(made.clientId, "mcps_wrong"), {}]) {
        const res = await tokenRequest(
          headers === undefined || Object.keys(headers).length === 0
            ? { grant_type: "client_credentials", client_id: made.clientId }
            : { grant_type: "client_credentials" },
          headers,
        );
        expect(res.status).toBe(401);
        expect((await res.json()).error).toBe("invalid_client");
      }
      expect((await keyRows(agent)).length).toBe(before);
    });

    it("refuses an unknown client", async () => {
      const res = await tokenRequest({ grant_type: "client_credentials" }, basic("mcpc_nobody", "mcps_x"));
      expect(res.status).toBe(401);
    });

    it("never answers a person's client: hand-made confidential, hand-made public, DCR, CIMD", async () => {
      const confidential = await oauth.createManualOAuthClient(db, {
        clientName: "pmc",
        redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
        confidential: true,
        actorIdentityId: person,
      });
      const res = await tokenRequest(
        { grant_type: "client_credentials" },
        basic(confidential.clientId, confidential.clientSecret!),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("unauthorized_client");

      const pub = await oauth.createManualOAuthClient(db, {
        clientName: "Claude",
        redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
        confidential: false,
        actorIdentityId: person,
      });
      for (const clientId of [pub.clientId, "https://claude.ai/oauth/mcp-oauth-client-metadata"]) {
        const r = await tokenRequest({ grant_type: "client_credentials", client_id: clientId });
        expect(r.status).toBe(400);
        expect((await r.json()).error).toBe("unauthorized_client");
      }
      expect(await keyRows(person)).toHaveLength(0);
      await db.delete(schema.mcpOauthClients).where(
        orm.inArray(schema.mcpOauthClients.clientId, [confidential.clientId, pub.clientId]),
      );
    });

    it("will not make a client for a person", async () => {
      await expect(oauth.createAgentOAuthClient(db, { identityId: person, actorIdentityId: owner })).rejects.toMatchObject({
        reason: "not_an_agent",
      });
    });

    it("refuses a client forced onto a person by hand: the mint checks the agent again", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      await db
        .update(schema.mcpOauthClients)
        .set({ agentIdentityId: person })
        .where(orm.eq(schema.mcpOauthClients.clientId, made.clientId));
      const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_grant");
      expect(await keyRows(person)).toHaveLength(0);
    });

    it("refuses an agent with no live grant", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: ungranted, actorIdentityId: owner });
      const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
      expect((await res.json()).error).toBe("invalid_grant");
      expect(await keyRows(ungranted)).toHaveLength(0);
    });

    it("refuses a suspended agent, and a token it held stops on its next call", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      const ok = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
      const { access_token } = await ok.json();
      expect(await keys.authenticateSuiteKey(db, access_token)).not.toBeNull();

      await db.update(schema.identities).set({ status: "suspended" }).where(orm.eq(schema.identities.id, agent));
      try {
        const before = (await keyRows(agent)).length;
        const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
        expect((await res.json()).error).toBe("invalid_grant");
        expect((await keyRows(agent)).length).toBe(before);
        expect(await keys.authenticateSuiteKey(db, access_token)).toBeNull();
      } finally {
        await db.update(schema.identities).set({ status: "active" }).where(orm.eq(schema.identities.id, agent));
      }
    });

    it("refuses an agent in a suspended organisation", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: sleepyAgent, actorIdentityId: owner });
      await db.update(schema.orgs).set({ status: "suspended" }).where(orm.eq(schema.orgs.id, sleepyOrgId));
      try {
        const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
        expect((await res.json()).error).toBe("invalid_grant");
        expect(await keyRows(sleepyAgent)).toHaveLength(0);
      } finally {
        await db.update(schema.orgs).set({ status: "active" }).where(orm.eq(schema.orgs.id, sleepyOrgId));
      }
    });

    it("stops answering a client once it is removed", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      expect(
        await oauth.deleteAgentOAuthClient(db, { clientId: made.clientId, identityId: agent, actorIdentityId: owner }),
      ).toBe(true);
      const res = await tokenRequest({ grant_type: "client_credentials" }, basic(made.clientId, made.clientSecret));
      expect(res.status).toBe(401);
    });

    it("keeps an agent's client off the hand-made list, and out of the page's delete", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      expect((await oauth.listManualOAuthClients(db)).map((c) => c.clientId)).not.toContain(made.clientId);
      expect(await oauth.deleteManualOAuthClient(db, { clientId: made.clientId, actorIdentityId: owner })).toBe(false);
      expect((await oauth.listAgentOAuthClients(db, agent)).map((c) => c.clientId)).toContain(made.clientId);
    });

    it("never mints the console's cfa_ key: the token is a suite key whatever scope is asked", async () => {
      const made = await oauth.createAgentOAuthClient(db, { identityId: agent, actorIdentityId: owner });
      const res = await tokenRequest(
        { grant_type: "client_credentials", scope: "mcp" },
        basic(made.clientId, made.clientSecret),
      );
      const body = await res.json();
      expect(body.scope).toBe("suite");
      expect(body.access_token.startsWith("cfs_")).toBe(true);
      expect((await keys.authenticateSuiteKey(db, body.access_token))?.identityId).toBe(agent);
    });
  });

  describe("expiring keys", () => {
    it("gives a new agent key the default lifetime, and honours an explicit one or none", async () => {
      const dflt = await keys.createAgentSuiteKey(db, { identityId: agent, label: "default", actorIdentityId: owner });
      const days = (dflt.row.expiresAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(89.9);
      expect(days).toBeLessThan(90.1);

      const never = await keys.createAgentSuiteKey(db, {
        identityId: agent,
        label: "never",
        actorIdentityId: owner,
        expiresAt: null,
      });
      expect(never.row.expiresAt).toBeNull();

      const soon = new Date(Date.now() + 5 * 86_400_000);
      const short = await keys.createAgentSuiteKey(db, {
        identityId: agent,
        label: "short",
        actorIdentityId: owner,
        expiresAt: soon,
      });
      expect(short.row.expiresAt!.getTime()).toBe(soon.getTime());
    });

    it("leaves a person's key without an expiry unless asked", async () => {
      const k = await keys.createSuiteKey(db, { identityId: person, label: "laptop", actorIdentityId: person });
      expect(k.row.expiresAt).toBeNull();
      expect((await keys.authenticateSuiteKey(db, k.token))?.identityId).toBe(person);
    });

    it("refuses an expiry in the past", async () => {
      await expect(
        keys.createSuiteKey(db, {
          identityId: person,
          label: "stale",
          actorIdentityId: person,
          expiresAt: new Date(Date.now() - 1000),
        }),
      ).rejects.toMatchObject({ reason: "bad_expiry" });
    });

    it("refuses a suite key past its expiry on every wire path, lets a scheduled run through, and keeps an old key working", async () => {
      const k = await keys.createSuiteKey(db, { identityId: person, label: "ticking", actorIdentityId: person });
      const legacy = await keys.createSuiteKey(db, { identityId: person, label: "legacy", actorIdentityId: person });
      expect(await keys.authenticateSuiteKey(db, k.token)).not.toBeNull();
      expect((await keys.suiteCallerByKeyId(db, k.row.id, person)).ok).toBe(true);

      await db
        .update(schema.mcpApiKeys)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(orm.eq(schema.mcpApiKeys.id, k.row.id));

      expect(await keys.authenticateSuiteKey(db, k.token)).toBeNull();
      // A scheduled run acts as the person, not as the expired credential: expiry does not end a job.
      expect((await keys.suiteCallerByKeyId(db, k.row.id, person)).ok).toBe(true);
      expect((await keys.listAllMcpKeys(db)).map((r) => r.id)).not.toContain(k.row.id);
      expect((await keys.listAllMcpKeys(db)).map((r) => r.id)).toContain(legacy.row.id);
      expect(await keys.authenticateSuiteKey(db, legacy.token)).not.toBeNull();
    });
  });
});
