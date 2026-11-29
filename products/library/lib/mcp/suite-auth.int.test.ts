import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The `codefox` gateway's per-call token at /api/mcp, against a real database: it is accepted only
 * with `CODEFOX_AUTH_ISSUER` set, resolved strictly by `app_user_id`, and an agent reached this way
 * gets exactly its own rights. Signed with a throwaway Ed25519 key whose JWKS an injected fetch serves.
 */

const ISSUER = "https://auth.suite.test";
process.env.CODEFOX_AUTH_ISSUER = `${ISSUER}/`;

const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
const jwk = await exportJWK(pair.publicKey);
const kid = await calculateJwkThumbprint(jwk);
const jwksBody = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
const jwksFetch = (async () => new Response(jwksBody, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
// The route's verifier takes the global fetch when it is first built.
vi.stubGlobal("fetch", jwksFetch);

const { eq } = await import("drizzle-orm");
const { SUITE_MCP_TOKEN_TYP } = await import("@codefox/shared/mcp/suite-token.ts");
const { POST } = await import("@/app/api/mcp/route");
const { getDb } = await import("@/lib/db/client");
const { spaces, users } = await import("@/lib/db/schema");
const { seedOrg, seedPerson, seedSpace } = await import("@/lib/test/shell-factories");
const { resolveCredential } = await import("./auth");

afterAll(() => {
  vi.unstubAllGlobals();
  delete process.env.CODEFOX_AUTH_ISSUER;
});

let person: Awaited<ReturnType<typeof seedPerson>>;
let agent: Awaited<ReturnType<typeof seedPerson>>;
let theirs: { id: string };
let notTheirs: { id: string };

beforeAll(async () => {
  const org = await seedOrg();
  person = await seedPerson(org);
  agent = await seedPerson(org, { kind: "agent" });
  await getDb().update(users).set({ ownerUserId: person.id }).where(eq(users.id, agent.id));
  theirs = await seedSpace(org, { name: "Agent desk", visibility: "private", members: [[agent.id, "edit"], [person.id, "manage"]] });
  notTheirs = await seedSpace(org, { name: "Board minutes", visibility: "private", members: [[person.id, "manage"]] });
  await getDb().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, theirs.id));
});

async function sign(opts: { appUserId?: string | null; email?: string; aud?: string; typ?: string; iat?: number; exp?: number } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    // Somebody else's address on purpose: the identity is app_user_id alone.
    email: opts.email ?? person.email,
    name: "Gateway caller",
    orgId: "org_console",
    app_user_id: opts.appUserId === undefined ? agent.id : opts.appUserId,
    app_role: "member",
    grants: [{ app: "library", role: "member" }],
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_MCP_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "library")
    .setSubject("idn_1")
    .setIssuedAt(opts.iat ?? now)
    .setExpirationTime(opts.exp ?? now + 30)
    .setJti(crypto.randomUUID())
    .sign(pair.privateKey);
}

const call = (bearer: string) =>
  POST(
    new Request("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_spaces", arguments: {} } }),
    }),
  );

describe("the suite token", () => {
  it("reaches an agent with its own rights, and nothing of its owner's", async () => {
    const res = await call(await sign());
    expect(res.status).toBe(200);
    const ids = ((await res.json()) as any).result.structuredContent.spaces.map((s: { id: string }) => s.id);
    expect(ids).toContain(theirs.id);
    expect(ids).not.toContain(notTheirs.id);
  });

  it("reaches a person as that person", async () => {
    const res = await call(await sign({ appUserId: person.id }));
    expect(((await res.json()) as any).result.structuredContent.spaces.map((s: { id: string }) => s.id)).toContain(notTheirs.id);
  });

  it("is refused replayed, expired, for another product, or as a sign-in assertion", async () => {
    const once = await sign();
    expect((await call(once)).status).toBe(200);
    expect((await call(once)).status).toBe(401);
    const now = Math.floor(Date.now() / 1000);
    expect((await call(await sign({ iat: now - 120, exp: now - 60 }))).status).toBe(401);
    expect((await call(await sign({ aud: "pampas" }))).status).toBe(401);
    expect((await call(await sign({ typ: "JWT" }))).status).toBe(401);
  });

  it("never falls back to the email, and refuses a switched-off user", async () => {
    expect((await call(await sign({ appUserId: null, email: person.email }))).status).toBe(401);
    expect((await call(await sign({ appUserId: "usr_nobody", email: person.email }))).status).toBe(401);
    const gone = await seedPerson(await seedOrg(), { deactivated: true });
    expect((await call(await sign({ appUserId: gone.id }))).status).toBe(401);
  });

  it("is refused outright where Library has no issuer to trust", async () => {
    expect(await resolveCredential(await sign(), { verify: null })).toMatchObject({ ok: false });
  });
});
