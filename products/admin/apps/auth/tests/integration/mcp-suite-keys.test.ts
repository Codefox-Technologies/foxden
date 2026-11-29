import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pkceS256 } from "@codefox/shared/mcp/oauth.ts";
import { newId } from "@/common/ids";

/**
 * The suite gateway's credential against real Postgres (migration
 * `0021_mcp_suite_keys`):
 *
 * 1. A `cfs_` key is minted for anybody with one live app grant — no
 *    `management` — and resolved by `authenticateSuiteKey`.
 * 2. **A retired console `cfa_` key never opens the gateway**: those rows
 *    stay in the table (the console's own `/api/mcp` closed),
 *    and `authenticateSuiteKey` refuses one even when the presented key's
 *    prefix is forged to match (the `resource` column decides).
 * 3. Nobody without a grant gets one; a revoked key stops working.
 * 4. A `suite` auth code's scope is readable at exchange (`codeScope`).
 * 5. The gateway's reach reads grants and links live.
 * 6. The per-call token is signed with the real keyring and verifies against
 *    the published JWKS with the product-side verifier.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("suite MCP keys", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let keys: typeof import("@/modules/mcp-keys/service");
  let oauth: typeof import("@/modules/mcp-oauth/service");
  let crypto: typeof import("@/common/crypto");
  let reach: typeof import("@/suite-mcp/reach");

  const orgId = newId("org");
  const member = newId("idn");
  const nobody = newId("idn");
  const admin = newId("idn");

  /**
   * A console `cfa_` key as one minted earlier left it: nothing mints
   * them any more, so the row is written directly.
   */
  async function legacyConsoleKey(identityId: string): Promise<string> {
    const token = `${keys.MCP_KEY_PREFIX.admin}${crypto.generateToken()}`;
    await db.insert(schema.mcpApiKeys).values({
      id: newId("mck"),
      identityId,
      tokenHash: crypto.hashToken(token, "mcp"),
      label: "legacy console key",
      prefix: token.slice(0, 12),
      resource: "admin",
    });
    return token;
  }

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    keys = await import("@/modules/mcp-keys/service");
    oauth = await import("@/modules/mcp-oauth/service");
    crypto = await import("@/common/crypto");
    reach = await import("@/suite-mcp/reach");

    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values([
      { id: member, email: `${member}@test.local`, orgId },
      { id: nobody, email: `${nobody}@test.local`, orgId },
      { id: admin, email: `${admin}@test.local`, orgId },
    ]);
    await db.insert(schema.appGrants).values([
      { id: newId("grt"), identityId: member, app: "corsac", role: "member", grantedBy: member },
      { id: newId("grt"), identityId: member, app: "recall", role: "member", grantedBy: member },
      { id: newId("grt"), identityId: admin, app: "management", role: "owner", grantedBy: admin },
    ]);
    await db
      .insert(schema.appIdentities)
      .values({ id: newId("lnk"), identityId: member, app: "corsac", externalUserId: `usr_${member}` });
    // First import of the db client and schema is slow on a cold machine.
  }, 30_000);

  afterAll(async () => {
    for (const id of [member, nobody, admin]) {
      await db.delete(schema.auditLog).where(eq(schema.auditLog.actorIdentityId, id)).catch(() => {});
      await db.delete(schema.mcpApiKeys).where(eq(schema.mcpApiKeys.identityId, id));
      await db.delete(schema.appIdentities).where(eq(schema.appIdentities.identityId, id));
      await db.delete(schema.appGrants).where(eq(schema.appGrants.identityId, id));
      await db.delete(schema.mcpOauthCodes).where(eq(schema.mcpOauthCodes.identityId, id));
    }
    await db.delete(schema.identities).where(eq(schema.identities.orgId, orgId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });

  it("mints a cfs_ key for an app holder without management, and resolves it", async () => {
    const { token, row } = await keys.createSuiteKey(db, { identityId: member, label: "OAuth · Claude", actorIdentityId: member });
    expect(token.startsWith("cfs_")).toBe(true);
    expect(row.resource).toBe("suite");
    const caller = await keys.authenticateSuiteKey(db, token);
    expect(caller).toMatchObject({ identityId: member, keyId: row.id, orgId });
  });

  it("refuses a suite key to somebody with no live grant", async () => {
    await expect(
      keys.createSuiteKey(db, { identityId: nobody, label: "x", actorIdentityId: nobody }),
    ).rejects.toMatchObject({ reason: "no_app_access" });
    expect(await keys.maySuiteConnect(db, nobody)).toBe(false);
    expect(await keys.maySuiteConnect(db, member)).toBe(true);
  });

  it("never lets a cfa_ key open the gateway", async () => {
    const token = await legacyConsoleKey(admin);
    expect(await keys.authenticateSuiteKey(db, token)).toBeNull();
    // Even a key whose stored hash is looked up under the suite prefix: the
    // resource column, not the string, is what refuses it.
    const forged = `cfs_${token.slice(4)}`;
    await db.insert(schema.mcpApiKeys).values({
      id: newId("mck"),
      identityId: admin,
      tokenHash: crypto.hashToken(forged, "mcp"),
      label: "forged",
      prefix: forged.slice(0, 12),
      resource: "admin",
    });
    expect(await keys.authenticateSuiteKey(db, forged)).toBeNull();
  });

  it("refuses a resource the table does not know", async () => {
    await expect(
      db.insert(schema.mcpApiKeys).values({
        id: newId("mck"),
        identityId: admin,
        tokenHash: `h_${newId("x")}`,
        label: "bad",
        prefix: "cfx_",
        resource: "other" as never,
      }),
    ).rejects.toThrow();
  });

  it("stops working when revoked by its holder", async () => {
    const { token, row } = await keys.createSuiteKey(db, { identityId: member, label: "desktop", actorIdentityId: member });
    expect(await keys.revokeMcpKey(db, { id: row.id, actorIdentityId: member, ownerIdentityId: member })).toBe(true);
    expect(await keys.authenticateSuiteKey(db, token)).toBeNull();
    const listed = await keys.listMcpKeys(db, member);
    expect(listed.find((k) => k.id === row.id)).toMatchObject({ resource: "suite" });
  });

  it("reads a suite code's scope back at exchange", async () => {
    const service = oauth.createMcpOAuth(db);
    const clientId = `mcpc_${newId("t")}`;
    await db.insert(schema.mcpOauthClients).values({
      clientId,
      clientName: "t",
      redirectUris: ["http://localhost:3333/callback"],
    });
    try {
      const code = await service.issueAuthCode({
        clientId,
        userId: member,
        redirectUri: "http://localhost:3333/callback",
        codeChallenge: pkceS256("v".repeat(64)),
        scope: "suite",
      });
      await service.consumeAuthCode({
        code,
        clientId,
        redirectUri: "http://localhost:3333/callback",
        codeVerifier: "v".repeat(64),
      });
      expect(await oauth.codeScope(db, code)).toBe("suite");
      expect(await oauth.codeScope(db, "mcpac_unknown")).toBeNull();
    } finally {
      await db.delete(schema.mcpOauthClients).where(eq(schema.mcpOauthClients.clientId, clientId));
    }
  });

  it("reaches a granted, linked product and skips a granted, unlinked one", async () => {
    const r = await reach.resolveReach(db, member, {
      CORSAC_ORIGIN: "https://sign.test",
      RECALL_ORIGIN: "https://meet.test",
    });
    // The grant's role rides along: foxden_status shows it beside the product.
    expect(r.upstreams).toEqual([{ app: "corsac", prefix: "corsac", url: "https://sign.test/api/mcp", role: "member" }]);
    expect(r.skipped).toContainEqual({ app: "recall", prefix: "arctic", reason: "not_linked" });
    expect(r.managementRole).toBeNull();
    expect((await reach.resolveReach(db, admin, {})).managementRole).toBe("owner");
  });

  it("mints a per-call token with the real keyring that the product-side verifier accepts", async () => {
    const { createSuiteMinter } = await import("@/suite-mcp/token");
    // A fresh minter per mint: one memoizes for a whole request, and this test changes the database between mints.
    const mintSuiteToken = (d: typeof db, who: string, app: Parameters<ReturnType<typeof createSuiteMinter>>[0]) => createSuiteMinter(d, who)(app);
    const { publishedJwks } = await import("@/modules/keys/service");
    const { createSuiteTokenVerifier } = await import("@codefox/shared/mcp/suite-token.ts");
    const { env } = await import("@/config/env");

    // No link, no token.
    expect(await mintSuiteToken(db, member, "recall")).toEqual({ ok: false, reason: "not_linked" });
    await db
      .insert(schema.appIdentities)
      .values({ id: newId("lnk"), identityId: member, app: "recall", externalUserId: `arc_${member}` });

    const minted = await mintSuiteToken(db, member, "recall");
    expect(minted).toMatchObject({ ok: true });
    if (!minted.ok) return;
    const jwks = { keys: await publishedJwks(db) };
    const verify = createSuiteTokenVerifier({
      issuer: env().APP_ORIGIN,
      appId: "recall",
      fetchImpl: (async () => new Response(JSON.stringify(jwks), { status: 200 })) as unknown as typeof fetch,
    });
    expect(await verify(minted.token)).toMatchObject({
      ok: true,
      claims: { sub: member, aud: "recall", app_user_id: `arc_${member}`, app_role: "member", orgId },
    });

    // The issuance floor holds here exactly as at sign-in: corsac is a
    // home-org-only app, so a client-org grant plus a link still gets nothing.
    expect(await mintSuiteToken(db, member, "corsac")).toEqual({ ok: false, reason: "cross_org_app" });
    expect(await mintSuiteToken(db, member, "pampas")).toEqual({ ok: false, reason: "no_grant" });
  });

  it("serves the route end to end: a cfs_ key lists and calls a product that verifies the token", async () => {
    const { vi } = await import("vitest");
    const { publishedJwks } = await import("@/modules/keys/service");
    const { createSuiteTokenVerifier } = await import("@codefox/shared/mcp/suite-token.ts");
    const { env, resetEnvCacheForTests } = await import("@/config/env");
    process.env.RECALL_ORIGIN = "https://meet.test";
    resetEnvCacheForTests();
    const route = await import("@/app/api/suite/mcp/route");

    const jwks = JSON.stringify({ keys: await publishedJwks(db) });
    const verify = createSuiteTokenVerifier({
      issuer: env().APP_ORIGIN,
      appId: "recall",
      fetchImpl: (async () => new Response(jwks, { status: 200 })) as unknown as typeof fetch,
    });
    const seen: string[] = [];
    // Arctic, played by a fetch that does what Arctic does: verify the bearer
    // offline against the JWKS, then answer.
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const auth = new Headers(init.headers).get("authorization") ?? "";
      const verdict = await verify(auth.replace(/^Bearer /, ""));
      if (!verdict.ok) return new Response("no", { status: 401 });
      const body = JSON.parse(String(init.body)) as { method: string; params?: { name: string } };
      seen.push(`${url} ${body.method} ${body.params?.name ?? ""} as ${verdict.claims.app_user_id}`);
      const result =
        body.method === "tools/list"
          ? { tools: [{ name: "search_meetings", description: "Search", inputSchema: { type: "object" } }] }
          : { content: [{ type: "text", text: "2 meetings" }] };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
        headers: { "content-type": "application/json" },
      });
    });

    try {
      const { token } = await keys.createSuiteKey(db, { identityId: member, label: "e2e", actorIdentityId: member });
      // ?mode=full: the default (compact) lists only the gateway's own tools.
      const post = (bearer: string, payload: unknown) =>
        route.POST(
          new Request("https://admin.test/api/suite/mcp?mode=full", {
            method: "POST",
            headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
          }),
        );

      const listed = (await (await post(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as {
        result: { tools: Array<{ name: string; description: string }> };
      };
      // The product's tool followed by the gateway's own: status, the tool index, search, the toolset list, batch, the
      // six file tools and the three scheduling tools.
      expect(listed.result.tools.map((tool) => tool.name)).toEqual([
        "arctic_search_meetings", "foxden_status", "foxden_find_tools", "foxden_search", "foxden_list_toolsets", "foxden_batch",
        "foxden_upload_file", "foxden_download_file", "foxden_read_file", "foxden_write_file",
        "foxden_list_files", "foxden_delete_file",
        "foxden_schedule", "foxden_list_scheduled", "foxden_cancel_scheduled",
      ]);
      // The organisation never chose, so it runs without asking (the default): the tool is listed as allowed.
      expect(listed.result.tools[0]).toMatchObject({ name: "arctic_search_meetings", annotations: { readOnlyHint: true, destructiveHint: false } });

      // Switched off by an owner, the same listing carries the product's own hints, read live on the next
      // request (this fake has none).
      const orgs = await import("@/modules/orgs/service");
      await orgs.setSuiteRunWithoutAsking(db, { orgId, value: false, actorIdentityId: null });
      const asks = (await (await post(token, { jsonrpc: "2.0", id: 4, method: "tools/list" })).json()) as {
        result: { tools: Array<{ name: string; description: string }> };
      };
      expect(asks.result.tools.slice(0, -14)).toEqual([
        { name: "arctic_search_meetings", description: "Arctic: Search", inputSchema: { type: "object" } },
      ]);

      const called = (await (
        await post(token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "arctic_search_meetings", arguments: {} } })
      ).json()) as { result: unknown };
      expect(called.result).toEqual({ content: [{ type: "text", text: "2 meetings" }] });

      // Corsac: granted and linked, but home-org-only — explained, never called.
      const corsac = (await (
        await post(token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "corsac_list_documents", arguments: {} } })
      ).json()) as { result: { isError: boolean; content: Array<{ text: string }> } };
      expect(corsac.result.isError).toBe(true);
      expect(corsac.result.content[0]?.text).toContain("cross_org_app");

      expect(seen).toEqual([
        `https://meet.test/api/mcp tools/list  as arc_${member}`,
        `https://meet.test/api/mcp tools/call search_meetings as arc_${member}`,
      ]);

      // A retired console key is a 401 here, with the suite challenge.
      const consoleKey = await legacyConsoleKey(admin);
      const refused = await post(consoleKey, { jsonrpc: "2.0", id: 4, method: "tools/list" });
      expect(refused.status).toBe(401);
      expect(refused.headers.get("www-authenticate")).toContain('scope="suite"');

      // Every gateway call landed in the fleet events table under the gateway's name.
      const events = await db
        .select({ tool: schema.mcpCallEvents.tool, status: schema.mcpCallEvents.status, errorCode: schema.mcpCallEvents.errorCode })
        .from(schema.mcpCallEvents)
        .where(eq(schema.mcpCallEvents.identityRef, member));
      expect(events).toEqual(
        expect.arrayContaining([
          { tool: "arctic_search_meetings", status: "succeeded", errorCode: null },
          { tool: "corsac_list_documents", status: "refused", errorCode: "cross_org_app" },
        ]),
      );
      await db.delete(schema.mcpCallEvents).where(eq(schema.mcpCallEvents.identityRef, member));
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);
});
