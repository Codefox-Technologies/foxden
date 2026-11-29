import { generateKeyPairSync } from "node:crypto";
import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAssertionClient } from "@codefox/shared/assertions/client.ts";
import { SUITE_READ_TOKEN_TYP, createReaderTokenVerifier } from "@codefox/shared/auth/reader-token.ts";
import { buildSuiteMintRequest, readSuiteMintAnswer, type SuiteMintAsk } from "@codefox/shared/contracts/suite-graph.ts";
import { createSuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";

/**
 * Minting reader-bound tokens, against a small in-memory Admin: identities,
 * grants and `app_identities` links, read through the same three functions
 * the real floor uses (the floor itself is covered against Postgres in
 * tests/integration/issuance.test.ts). The signing is real, with a local
 * Ed25519 key served as the issuer's JWKS, and every token is checked the way
 * a product checks it, with `createReaderTokenVerifier`.
 */

const ISSUER = "https://admin.test";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
const kid = await calculateJwkThumbprint(jwk as never, "sha256");
const jwks = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
const fetchImpl = (async () => new Response(jwks, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

interface Identity {
  status: "active" | "suspended";
  orgStatus: "active" | "suspended";
  kind: "person" | "agent";
  owner?: string;
  email: string;
  grants: Record<string, string>;
  links: Record<string, string>;
}

let world: Record<string, Identity>;
const reads = { floor: 0, link: 0, grants: 0, key: 0 };

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: `${ISSUER}/` }) }));
vi.mock("@/modules/grants/service", () => ({
  grantsForIdentity: async (_db: unknown, id: string) => {
    reads.grants++;
    return Object.entries(world[id]?.grants ?? {}).map(([app, role]) => ({ app, role, grantedAt: new Date() }));
  },
}));
vi.mock("@/modules/keys/service", () => ({
  ensureKeyring: async () => {},
  activeSigningKey: async () => {
    reads.key++;
    return { kid, privateKey };
  },
}));
vi.mock("@/modules/oidc/issuance", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The floor's order: identity, organisation, then the grant. Never the owner's.
  assertIssuanceFloor: async (_db: unknown, id: string, app: string) => {
    reads.floor++;
    const who = world[id];
    if (!who) return { ok: false, code: "no_grant" };
    if (who.status !== "active") return { ok: false, code: "identity_suspended" };
    if (who.orgStatus !== "active") return { ok: false, code: "org_suspended" };
    const role = who.grants[app];
    if (!role) return { ok: false, code: "no_grant" };
    return { ok: true, role, email: who.email, name: null, orgId: "org_codefox" };
  },
  resolveAppUserId: async (_db: unknown, id: string, app: string) => {
    reads.link++;
    return world[id]?.links[app] ?? null;
  },
  identityForAppUser: async (_db: unknown, app: string, userId: string) =>
    Object.entries(world).find(([, who]) => who.links[app] === userId)?.[0] ?? null,
}));

const { mintReaderTokens, readerTokenClaims, suiteReadCounts, READ_TOKENS_PER_MINUTE } = await import("./mint");

/** Any property read on it throws: the mint may reach the database only through the functions above. */
const untouchableDb = new Proxy({}, { get: (_t, p) => { throw new Error(`the mint touched db.${String(p)}`); } }) as never;

const ada = (over: Partial<Identity> = {}): Identity => ({
  status: "active",
  orgStatus: "active",
  kind: "person",
  email: "ada@codefox.ai",
  grants: { library: "member", fennec: "member", recall: "member", corsac: "member" },
  links: { library: "usr_lib_ada", fennec: "usr_fen_ada", recall: "usr_rec_ada", corsac: "usr_cor_ada" },
  ...over,
});

async function mint(asks: SuiteMintAsk[], appUserId = "usr_lib_ada") {
  const request = buildSuiteMintRequest({ appUserId, asks });
  const answer = await mintReaderTokens(untouchableDb, "library", request);
  return { answer, results: readSuiteMintAnswer(answer, request) };
}

const tokenOf = (results: Map<string, { ok: boolean; token?: string; refused?: string }>, key: string) => {
  const r = results.get(key);
  if (!r?.ok || !r.token) throw new Error(`no token for ${key}: ${JSON.stringify(r)}`);
  return r.token;
};

const verifierFor = (appId: "fennec" | "recall" | "corsac") => createReaderTokenVerifier({ issuer: ISSUER, appId, fetchImpl });

beforeEach(() => {
  world = { idn_ada: ada() };
  for (const k of Object.keys(reads) as Array<keyof typeof reads>) reads[k] = 0;
});

describe("minting a reader-bound token", () => {
  it("mints one per ask, in order, that the product accepts as that person for that operation", async () => {
    const { answer, results } = await mint([
      { app: "fennec", op: "may_see" },
      { app: "recall", op: "find" },
      { app: "fennec", op: "find" },
    ]);
    expect(answer.answers.map((a) => `${a.app}:${a.op}`)).toEqual(["fennec:may_see", "recall:find", "fennec:find"]);

    const token = tokenOf(results, "fennec:may_see");
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: "EdDSA", typ: SUITE_READ_TOKEN_TYP, kid });
    const verified = await verifierFor("fennec")(token, { op: "may_see" });
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims).toMatchObject({
      iss: ISSUER,
      aud: "fennec",
      sub: "idn_ada",
      azp: "library",
      op: "may_see",
      app_user_id: "usr_fen_ada",
      app_role: "member",
      orgId: "org_codefox",
    });
    expect(verified.claims.exp - verified.claims.iat).toBe(60);
    expect(verified.claims.jti).toMatch(/^srt_/);

    const recall = await verifierFor("recall")(tokenOf(results, "recall:find"), { op: "find" });
    expect(recall.ok && recall.claims.app_user_id).toBe("usr_rec_ada");
  });

  it("reads the person and the key once per call, and signs every token with its own jti", async () => {
    const { results } = await mint([
      { app: "fennec", op: "may_see" },
      { app: "fennec", op: "find" },
      { app: "corsac", op: "may_see" },
    ]);
    // The requester's floor once, Fennec's once, Corsac's once.
    expect(reads).toEqual({ floor: 3, link: 3, grants: 1, key: 1 });
    const jtis = [...results.values()].map((r) => (r.ok ? decodeJwt(r.token).jti : null));
    expect(new Set(jtis).size).toBe(3);
  });

  it("§17: a token for Fennec and may_see is refused by Corsac, by Fennec for find, and by Fennec a second time", async () => {
    const { results } = await mint([{ app: "fennec", op: "may_see" }]);
    const token = tokenOf(results, "fennec:may_see");
    const fennec = verifierFor("fennec");
    expect(await verifierFor("corsac")(token, { op: "may_see" })).toEqual({ ok: false, code: "aud_mismatch" });
    expect(await fennec(token, { op: "find" })).toEqual({ ok: false, code: "op_mismatch" });
    expect((await fennec(token, { op: "may_see" })).ok).toBe(true);
    expect(await fennec(token, { op: "may_see" })).toEqual({ ok: false, code: "replayed" });
  });

  it("is never a sign-in assertion or a suite MCP token (attack: one token class presented as another)", async () => {
    const { results } = await mint([{ app: "fennec", op: "may_see" }]);
    const token = tokenOf(results, "fennec:may_see");
    const signIn = createAssertionClient({ issuer: ISSUER, appId: "fennec", fetchImpl });
    expect(await signIn.verify(token)).toEqual({ ok: false, code: "typ_mismatch" });
    expect(await createSuiteTokenVerifier({ issuer: ISSUER, appId: "fennec", fetchImpl })(token)).toEqual({ ok: false, code: "typ_mismatch" });
  });
});

describe("refusing a token", () => {
  it("refuses every ask for a person not linked in Library, and reads nothing else", async () => {
    const { answer } = await mint([{ app: "fennec", op: "may_see" }, { app: "recall", op: "may_see" }], "usr_lib_nobody");
    expect(answer.answers).toEqual([
      { app: "fennec", op: "may_see", refused: "not_linked" },
      { app: "recall", op: "may_see", refused: "not_linked" },
    ]);
    expect(reads).toEqual({ floor: 0, link: 0, grants: 0, key: 0 });
  });

  it("refuses an ask for a product the person is not linked in, and mints the others", async () => {
    world.idn_ada = ada({ links: { library: "usr_lib_ada", fennec: "usr_fen_ada" } });
    const { results } = await mint([{ app: "fennec", op: "may_see" }, { app: "corsac", op: "may_see" }]);
    expect(results.get("fennec:may_see")?.ok).toBe(true);
    expect(results.get("corsac:may_see")).toEqual({ ok: false, refused: "not_linked" });
  });

  it("refuses an ask for a product the person has no grant to", async () => {
    world.idn_ada = ada({ grants: { library: "member", fennec: "member" } });
    const { results } = await mint([{ app: "fennec", op: "may_see" }, { app: "recall", op: "may_see" }]);
    expect(results.get("fennec:may_see")?.ok).toBe(true);
    expect(results.get("recall:may_see")).toEqual({ ok: false, refused: "no_grant" });
  });

  it("refuses every ask when the person has no grant to Library itself (the requester's floor)", async () => {
    world.idn_ada = ada({ grants: { fennec: "member", recall: "member" } });
    const { answer } = await mint([{ app: "fennec", op: "may_see" }, { app: "recall", op: "find" }]);
    expect(answer.answers.map((a) => ("refused" in a ? a.refused : "token"))).toEqual(["no_grant", "no_grant"]);
  });

  it("refuses a suspended identity and a suspended organisation", async () => {
    world.idn_ada = ada({ status: "suspended" });
    expect((await mint([{ app: "fennec", op: "may_see" }])).answer.answers[0]).toEqual({ app: "fennec", op: "may_see", refused: "identity_suspended" });
    world.idn_ada = ada({ orgStatus: "suspended" });
    expect((await mint([{ app: "fennec", op: "may_see" }])).answer.answers[0]).toEqual({ app: "fennec", op: "may_see", refused: "org_suspended" });
  });

  it("gives an agent tokens only through its own grants, never its owner's", async () => {
    world.idn_bot = {
      status: "active",
      orgStatus: "active",
      kind: "agent",
      owner: "idn_ada",
      email: "bot@agents.codefox.ai",
      grants: { library: "member" },
      links: { library: "usr_lib_bot", fennec: "usr_fen_bot" },
    };
    // Ada, its owner, holds Fennec; the agent does not.
    expect((await mint([{ app: "fennec", op: "may_see" }], "usr_lib_bot")).answer.answers[0]).toEqual({ app: "fennec", op: "may_see", refused: "no_grant" });

    world.idn_bot!.grants.fennec = "member";
    const { results } = await mint([{ app: "fennec", op: "may_see" }], "usr_lib_bot");
    const verified = await verifierFor("fennec")(tokenOf(results, "fennec:may_see"), { op: "may_see" });
    expect(verified.ok && { sub: verified.claims.sub, app_user_id: verified.claims.app_user_id }).toEqual({ sub: "idn_bot", app_user_id: "usr_fen_bot" });
  });

  it("rate-limits one person's tokens, and only that person's", async () => {
    world.idn_eve = ada({ email: "eve@codefox.ai", links: { library: "usr_lib_eve", fennec: "usr_fen_eve" } });
    for (let i = 0; i < READ_TOKENS_PER_MINUTE; i++) {
      expect((await mint([{ app: "fennec", op: "may_see" }], "usr_lib_eve")).results.get("fennec:may_see")?.ok).toBe(true);
    }
    expect((await mint([{ app: "fennec", op: "may_see" }], "usr_lib_eve")).results.get("fennec:may_see")).toEqual({ ok: false, refused: "rate_limited" });
    expect((await mint([{ app: "fennec", op: "may_see" }])).results.get("fennec:may_see")?.ok).toBe(true);
  });

  it("counts what it mints and refuses, and writes nothing per token", async () => {
    const before = suiteReadCounts();
    world.idn_ada = ada({ grants: { library: "member", fennec: "member" } });
    // The database proxy throws on any touch, so getting here at all is the "no row written".
    await mint([{ app: "fennec", op: "may_see" }, { app: "recall", op: "may_see" }]);
    const after = suiteReadCounts();
    expect(after.minted - before.minted).toBe(1);
    expect((after.refused.no_grant ?? 0) - (before.refused.no_grant ?? 0)).toBe(1);
  });
});

describe("readerTokenClaims", () => {
  it("is the person's claims for the target, with a 60-second life and a fresh jti", () => {
    const now = new Date("2026-11-02T10:00:00Z");
    const input = { identityId: "idn_ada", app: "fennec" as const, now, floor: { role: "member", email: "ada@codefox.ai", name: null, orgId: "org_codefox" }, appUserId: "usr_fen_ada", grants: [] };
    const claims = readerTokenClaims(input);
    expect(claims).toMatchObject({ aud: "fennec", sub: "idn_ada", app_user_id: "usr_fen_ada", iat: 1_793_613_600, exp: 1_793_613_660 });
    expect(readerTokenClaims(input).jti).not.toBe(claims.jti);
  });
});
