import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pkceS256 } from "@codefox/shared/mcp/oauth.ts";
import { newId } from "@/common/ids";

/**
 * A hand-made confidential client end to end, through the real routes over
 * real Postgres (migration `0022_mcp_oauth_manual_clients`):
 *
 * 1. `/api/oauth/token` refuses the client's code without its secret (401,
 *    `Basic realm="codefox-admin"`) and does not spend it; with the secret in
 *    HTTP Basic it mints a `cfs_` key for the `foxden` gateway, whatever
 *    scope the code was issued with (the console's own `/api/mcp` and its
 *    `cfa_` keys were retired).
 * 2. The minted key opens the gateway through `x-api-key` and
 *    `x-auth-token`, the header names claude.ai's "Request headers" accept.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);

describe("hand-made OAuth client through the routes", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let oauth: typeof import("@/modules/mcp-oauth/service");
  let token: typeof import("@/app/api/oauth/token/route");
  let suite: typeof import("@/app/api/suite/mcp/route");

  const orgId = newId("org");
  const admin = newId("idn");
  let clientId = "";
  let clientSecret = "";

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
    oauth = await import("@/modules/mcp-oauth/service");
    token = await import("@/app/api/oauth/token/route");
    suite = await import("@/app/api/suite/mcp/route");

    await db.insert(schema.orgs).values({ id: orgId, name: `Org ${orgId}`, kind: "client" });
    await db.insert(schema.identities).values({ id: admin, email: `${admin}@test.local`, orgId });
    await db.insert(schema.appGrants).values({
      id: newId("grt"),
      identityId: admin,
      app: "management",
      role: "member",
      grantedBy: admin,
    });
    const created = await oauth.createManualOAuthClient(db, {
      clientName: "Ops Claude",
      redirectUris: [CALLBACK],
      confidential: true,
      actorIdentityId: admin,
    });
    clientId = created.clientId;
    clientSecret = created.clientSecret!;
  }, 30_000);

  afterAll(async () => {
    await db.delete(schema.mcpOauthClients).where(eq(schema.mcpOauthClients.clientId, clientId));
    await db.delete(schema.auditLog).where(eq(schema.auditLog.actorIdentityId, admin)).catch(() => {});
    await db.delete(schema.mcpApiKeys).where(eq(schema.mcpApiKeys.identityId, admin));
    await db.delete(schema.appGrants).where(eq(schema.appGrants.identityId, admin));
    await db.delete(schema.identities).where(eq(schema.identities.orgId, orgId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
  });

  const basic = () => `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;

  async function code(scope?: string) {
    return oauth.createMcpOAuth(db).issueAuthCode({
      clientId,
      userId: admin,
      redirectUri: CALLBACK,
      codeChallenge: pkceS256(VERIFIER),
      scope,
    });
  }

  function exchange(c: string, headers: Record<string, string> = {}) {
    return token.POST(
      new Request("http://localhost:3000/api/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: c,
          client_id: clientId,
          redirect_uri: CALLBACK,
          code_verifier: VERIFIER,
        }).toString(),
      }),
    );
  }

  const rpc = (headers: Record<string, string>) =>
    suite.POST(
      new Request("http://localhost:3000/api/suite/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );

  it("refuses the code without the secret, then redeems it with Basic into a cfs_ key that opens the gateway by header", async () => {
    const c = await code("suite");
    const refused = await exchange(c);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toBe('Basic realm="codefox-admin"');

    const res = await exchange(c, { authorization: basic() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { access_token: string; scope: string };
    expect(body.scope).toBe("suite");
    expect(body.access_token.startsWith("cfs_")).toBe(true);

    const viaApiKey = await rpc({ "x-api-key": body.access_token });
    expect(viaApiKey.status).toBe(200);
    expect(await viaApiKey.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    const viaAuthToken = await rpc({ "x-auth-token": `Bearer ${body.access_token}` });
    expect(viaAuthToken.status).toBe(200);
    // Never a second try: a bad Authorization header beats a good x-api-key.
    const shadowed = await rpc({ authorization: "Bearer cfs_nope", "x-api-key": body.access_token });
    expect(shadowed.status).toBe(401);
  });

  it("a code issued with no scope, or the retired console scope, still ends in a cfs_ key", async () => {
    for (const scope of [undefined, "mcp"]) {
      const res = await exchange(await code(scope), { authorization: basic() });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { access_token: string; scope: string };
      expect(body.scope).toBe("suite");
      expect(body.access_token.startsWith("cfs_")).toBe(true);
    }
  });
});
