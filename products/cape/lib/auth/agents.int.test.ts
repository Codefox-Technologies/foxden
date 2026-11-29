import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serveMcpPost } from "@codefox/shared/mcp/server.ts";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";

/**
 * An agent never signs in and never rises above the lowest member role (0089). "Agent" is
 * the principal kind (a non-human), not Cape's call-centre role of the same name. Every door is tried against a real
 * Postgres: the password form, Codefox/Google provisioning, an invitation link, a session, a promotion to admin or
 * lead, the first-boot count, and the `codefox` suite gateway, which must resolve it only by `app_user_id`.
 */
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { to }); } }));

const { env } = await import("@/lib/config/env");
const { db, sql } = await import("@/lib/db/client");
const schema = await import("@/lib/db/schema");
const { resetDb } = await import("@/lib/test/db");
const { newId } = await import("@/lib/ids");
const { POST: loginPOST } = await import("@/app/api/auth/login/route");
const { findOrCreateSsoUser } = await import("./sso");
const { needsSetup, bootstrapAdmin } = await import("./bootstrap");
const { createSession, getSessionUser } = await import("./session");
const { provisionAgent } = await import("./invite");
const { AGENT_CANNOT_SIGN_IN } = await import("./agents");
const { patchUser, acceptInvite } = await import("@/lib/admin/users");
const { createMcpAuthenticate, dispatchMcp } = await import("@/lib/mcp/server");
const contract = (await import("@/lib/mcp/mcp-contract.json")).default as Record<string, { role: "agent" | "lead" | "admin" }>;

const AGENT_EMAIL = "fox@agents.cape.test";
const ADMIN = "usr_adminAAAAAAAAAAA";
let agentId: string;

beforeEach(async () => {
  await resetDb();
  await db.insert(schema.users).values({ id: ADMIN, email: "admin@cape.test", name: "Ada", role: "admin" });
  const made = await provisionAgent(db, { email: AGENT_EMAIL, requestedRole: "admin", name: "Fox" });
  if (made.status !== "created") throw new Error(`expected created, got ${made.status}`);
  agentId = made.externalUserId!;
});

describe("an agent never signs in", () => {
  it("the password form refuses it the way a wrong password is refused", async () => {
    const body = new FormData();
    body.set("email", AGENT_EMAIL);
    body.set("password", "a-password-long-enough");
    const res = await loginPOST(new Request(`${env().BASE_URL}/api/auth/login`, { method: "POST", body, headers: { origin: env().BASE_URL } }));
    expect(res.status).toBe(303);
    expect(new URL(res.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid");
  });

  it("a Codefox or Google account at its address cannot adopt it: agent_cannot_sign_in, and the row is untouched", async () => {
    const before = (await db.select().from(schema.users).where(eq(schema.users.id, agentId)))[0];
    expect(await findOrCreateSsoUser(db, { email: " FOX@agents.cape.test", name: "Intruder" })).toEqual({ refuse: AGENT_CANNOT_SIGN_IN });
    expect((await db.select().from(schema.users).where(eq(schema.users.id, agentId)))[0]).toEqual(before);
  });

  it("a session for it resolves to nobody", async () => {
    const { token } = await createSession(db, agentId, {});
    expect(await getSessionUser(db, token)).toBeNull();
  });

  it("an invitation link cannot be redeemed for it", async () => {
    await db.insert(schema.userInvites).values({ id: newId("uiv"), email: AGENT_EMAIL, tokenHash: "h".repeat(64), invitedBy: ADMIN, userId: agentId,
      expiresAt: new Date(Date.now() + 3600_000) });
    // The link's token is its digest's preimage; `acceptInvite` digests the token it is handed, so forge the row for it.
    const { linkTokenDigest } = await import("@codefox/shared/auth/link-token.ts");
    const token = "A".repeat(32);
    await db.update(schema.userInvites).set({ tokenHash: linkTokenDigest(token) }).where(eq(schema.userInvites.userId, agentId));
    expect(await acceptInvite(token, "Fox", "hash")).toEqual({ status: "invalid" });
    expect((await db.select().from(schema.users).where(eq(schema.users.id, agentId)))[0]!.passwordHash).toBeNull();
  });
});

describe("an agent stays the lowest member role", () => {
  // Made role member with no password whatever Admin asked, and the database refusing it a password, a manager role or the
  // lead flag: app/api/admin/members/route.int.test.ts.
  it("promoting it to manager or team lead is refused, and nothing changes", async () => {
    expect(await patchUser({ via: "codefox-admin" }, agentId, { role: "admin" })).toEqual({ status: "agent_member_only" });
    expect(await patchUser({ via: "codefox-admin" }, agentId, { role: "lead" })).toEqual({ status: "agent_member_only" });
    expect((await db.select().from(schema.users).where(eq(schema.users.id, agentId)))[0]).toMatchObject({ role: "member", teamLead: false });
    // Staying an agent is fine, and so is switching it off.
    expect((await patchUser({ via: "codefox-admin" }, agentId, { role: "agent", active: false })).status).toBe("ok");
  });

  it("an agent alone is not 'set up': first boot stays open until a person exists", async () => {
    await sql`DELETE FROM users WHERE id = ${ADMIN}`;
    expect(await needsSetup(db)).toBe(true);
    // The password first boot opens too: the guard counts persons, not rows.
    const first = await bootstrapAdmin(db, { email: "first@cape.test", name: "First", password: "correct horse battery staple 42" });
    expect(first.role).toBe("admin");
    expect(await needsSetup(db)).toBe(false);
    await db.delete(schema.users).where(eq(schema.users.id, first.id));
    await db.insert(schema.users).values({ id: ADMIN, email: "admin@cape.test", name: "Ada", role: "admin" });
    expect(await needsSetup(db)).toBe(false);
  });
});

describe("the codefox suite gateway resolves an agent only by app_user_id, with member authority", () => {
  const ISSUER = "https://admin.codefox.test";
  let privateKey: CryptoKey, kid: string, jwks: typeof fetch;
  beforeAll(async () => {
    const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
    privateKey = pair.privateKey as CryptoKey;
    const jwk = await exportJWK(pair.publicKey);
    kid = await calculateJwkThumbprint(jwk);
    const doc = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
    jwks = (async () => new Response(doc, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  });
  async function sign(o: { role: string }) {
    const iat = Math.floor(Date.now() / 1000);
    const claims = { email: AGENT_EMAIL, name: "Fox", orgId: "org_codefox", app_role: o.role, grants: [{ app: "cape", role: o.role }], app_user_id: agentId };
    return new SignJWT(claims).setProtectedHeader({ alg: "EdDSA", kid, typ: SUITE_MCP_TOKEN_TYP }).setIssuer(ISSUER).setAudience("cape")
      .setSubject("idn_x").setIssuedAt(iat).setExpirationTime(iat + 30).setJti(crypto.randomUUID()).sign(privateKey);
  }
  const base = () => env().BASE_URL;
  const serve = (bearer: string, method: string, params?: unknown) =>
    serveMcpPost(new Request(`${base()}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }) }),
      { authenticate: createMcpAuthenticate({ issuer: () => ISSUER, fetchImpl: jwks }), dispatch: dispatchMcp });

  it("lists exactly the lowest role's tools, even when the token's own role claim says admin", async () => {
    const res = await serve(await sign({ role: "admin" }), "tools/list");
    expect(res.status).toBe(200);
    const listed = ((await res.json()).result.tools as { name: string }[]).map(t => t.name).sort();
    expect(listed).toEqual(Object.entries(contract).filter(([, e]) => e.role === "agent").map(([n]) => n).sort());
  });

  // A manager tool refused, never by email, a deactivated one refused: as for a person (lib/mcp/mcp.int.test.ts "every tool
  // above an agent's role", the tokens there all carrying one email; packages/shared/tests/mcp-suite-token.test.ts).
});
