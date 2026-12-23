import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { SUITE_READ_TOKEN_TYP } from "@codefox/shared/auth/reader-token.ts";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/access/actor";
import { resetAccessFeedForTests } from "@/lib/access/feed";
import { peopleAddresses } from "@/lib/email/recipients";
import { buildDigest } from "@/lib/core/digest/digest";
import { archiveRecord, createRecord } from "@/lib/core/records/commands";
import { hexOf } from "@/lib/ids";
import { setPrincipalActive } from "@/lib/principals/commands";
import { resetDb } from "@/lib/test/db";
import { setEnv } from "@/lib/test/env";
import { makeBoard, makePrincipal, makeStatus, makeType, run, seedWorkspace, type Seed } from "@/lib/test/factories";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { createPublicLink, setPublicLinksEnabled, shareState } from "@/lib/public/links";
import { createView } from "@/lib/core/views/commands";
import { readOutsideShares, stopOutsideShare } from "./outside-shares";
import { serveSuiteRead } from "./read";

/**
 * Each reader is answered exactly the records their own search and card reads would give them, and a token
 * that is not this person's, for this product and this operation, once, is answered nothing.
 */
const ISSUER = "https://admin.fixture.test";
afterAll(setEnv({
  CODEFOX_AUTH_ISSUER: ISSUER,
  CODEFOX_AUTH_ORIGIN: ISSUER,
  CODEFOX_AUTH_FEED_SECRET: "fixture-feed-secret-0123456789abcdef0123",
  ACCESS_ENFORCEMENT: "enforce",
}));

const ORIGIN = "https://work.fixture.test";
// One key for the file: the verifier is per process and caches the key set.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const KID = "fixture";
const feed: Array<{ kind: "granted" | "revoked"; externalUserId: string }> = [];
const admin = (async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== ISSUER) throw new Error(`unexpected fetch to ${url.origin}`);
  if (url.pathname === "/.well-known/jwks.json") return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: KID, alg: "EdDSA", use: "sig" }] });
  if (url.pathname !== "/api/feed/access-changes") return Response.json({ error: "not_found" }, { status: 404 });
  const entries = feed.map((e, i) => {
    const base = { orgId: "org_codefox", identityId: `idn_${i}`, app: "sechura", externalUserId: e.externalUserId, cursor: String(i + 1).padStart(20, "0") };
    return e.kind === "granted"
      ? { ...base, kind: "granted", id: `grt_${i}`, grantedAt: "2026-10-01T00:00:00.000Z", role: "member", expiresAt: null }
      : { ...base, kind: "revoked", id: `rev_${i}`, revokedAt: "2026-10-01T00:00:00.000Z", reason: "grant_revoked" };
  });
  const since = url.searchParams.get("since") ?? "0";
  const fresh = entries.filter((e) => e.cursor > since);
  return Response.json({ entries: fresh, nextCursor: fresh.at(-1)?.cursor ?? since.padStart(20, "0"), servedAt: new Date().toISOString() });
}) as typeof fetch;
let seed: Seed;
let owner: Actor, mo: Actor, guest: Actor, agent: Actor;
const rec = {} as Record<"open" | "done" | "secret" | "forMo" | "archived", string>;

beforeAll(async () => {
  await resetDb();
  seed = await seedWorkspace();
  owner = await makePrincipal(seed, { name: "Owner" });
  mo = await makePrincipal(seed, { name: "Mo" });
  guest = await makePrincipal(seed, { kind: "guest", name: "Guest" });
  agent = await makePrincipal(seed, { kind: "agent", name: "Agent" });
  const job = await makeType(seed, "job", "JOB", [
    { key: "note", name: "Note", type: "text" },
    { key: "owner", name: "Owner", type: "person", options: { participant: true } },
  ]);
  await makeStatus(seed, job.id, "status", [{ key: "open" }, { key: "done", category: "done" }]);
  await makeBoard(seed, job.id, "jobs");
  await makeBoard(seed, job.id, "secret", { owner, visibility: "private" });
  const make = async (as: Actor, board: string, title: string, values: Record<string, unknown> = {}) =>
    (await run(as, (ctx) => createRecord(ctx, { board, title, values }))).id;
  rec.open = await make(seed.admin, "jobs", "Falcon boiler service", { note: "pressure check" });
  rec.done = await make(seed.admin, "jobs", "Falcon handover", { status: "done" });
  rec.secret = await make(owner, "secret", "Falcon acquisition");
  rec.forMo = await make(owner, "secret", "Falcon for Mo", { owner: mo.principal.id });
  rec.archived = await make(seed.admin, "jobs", "Falcon old job");
  await run(seed.admin, (ctx) => archiveRecord(ctx, { recordId: rec.archived }));
});

beforeEach(() => {
  resetAccessFeedForTests();
  feed.length = 0;
  vi.stubGlobal("fetch", admin);
});
afterEach(() => vi.unstubAllGlobals());

const b64url = (v: string | Buffer) => Buffer.from(v).toString("base64url");

function token(who: Actor, over: { op?: string; azp?: string; aud?: string; typ?: string; appUserId?: string | null; appRole?: string; key?: typeof privateKey } = {}): string {
  const iat = Math.floor(Date.now() / 1000);
  const role = over.appRole ?? "member";
  const head = b64url(JSON.stringify({ alg: "EdDSA", kid: KID, typ: over.typ ?? SUITE_READ_TOKEN_TYP }));
  const body = b64url(JSON.stringify({
    iss: ISSUER, iat, exp: iat + 60, jti: randomBytes(12).toString("hex"), aud: over.aud ?? "sechura",
    sub: "idn_reader", email: who.principal.email ?? "agent@acme.test", name: null, app_user_id: over.appUserId === undefined ? who.principal.id : over.appUserId,
    app_role: role, orgId: "org_codefox", grants: [{ app: "sechura", role }], azp: over.azp ?? "library", op: over.op ?? "may_see",
  }));
  return `${head}.${body}.${b64url(sign(null, Buffer.from(`${head}.${body}`), over.key ?? privateKey))}`;
}

const post = (bearer: string | null, body: unknown) =>
  serveSuiteRead(new Request(`${ORIGIN}/api/suite/read`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  }), undefined, ORIGIN);

const refOf = (id: string) => `record/${hexOf(id)}`;
const allRefs = () => Object.values(rec).map(refOf);
const names = (ids: string[]) => ids.map((ref) => Object.entries(rec).find(([, id]) => refOf(id) === ref)![0]).sort();

async function maySee(bearer: string): Promise<string[]> {
  const res = await post(bearer, { v: 1, op: "may_see", refs: allRefs() });
  expect(res.status).toBe(200);
  return names(((await res.json()) as { records: Array<{ ref: string }> }).records.map((r) => r.ref));
}

async function find(bearer: string, q = "falcon"): Promise<string[]> {
  const res = await post(bearer, { v: 1, op: "find", q, limit: 20 });
  expect(res.status).toBe(200);
  return names(((await res.json()) as { records: Array<{ ref: string }> }).records.map((r) => r.ref));
}

describe("what each reader is answered", () => {
  it("a member sees the open board's records and the one that names them, never the private board's own", async () => {
    expect(await maySee(token(mo))).toEqual(["archived", "done", "forMo", "open"]);
    // Search leaves archived records out, as the app's own search does.
    expect(await find(token(mo, { op: "find" }))).toEqual(["done", "forMo", "open"]);
  });

  it("the private board's owner sees its records too", async () => {
    expect(await maySee(token(owner))).toEqual(["archived", "done", "forMo", "open", "secret"]);
    expect(await find(token(owner, { op: "find" }))).toEqual(["done", "forMo", "open", "secret"]);
  });

  it("a guest and an agent with no board see nothing", async () => {
    expect(await maySee(token(guest, { appRole: "guest" }))).toEqual([]);
    expect(await find(token(guest, { op: "find", appRole: "guest" }))).toEqual([]);
    expect(await maySee(token(agent))).toEqual([]);
  });

  it("says a record's title, its stage and display id, its page and the stage's category, and nothing else", async () => {
    const res = await post(token(mo), { v: 1, op: "may_see", refs: [refOf(rec.open), refOf(rec.done)] });
    expect(await res.json()).toEqual({
      v: 1,
      records: [
        { ref: refOf(rec.open), title: "Falcon boiler service", detail: "open · JOB-1", url: `${ORIGIN}/records/${rec.open}`, state: "open" },
        { ref: refOf(rec.done), title: "Falcon handover", detail: "done · JOB-2", url: `${ORIGIN}/records/${rec.done}`, state: "done" },
      ],
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers a record that is not there, or of another shape, as nothing", async () => {
    const res = await post(token(mo), { v: 1, op: "may_see", refs: ["record/0190d3c400007000800000000000dead"] });
    expect(await res.json()).toEqual({ v: 1, records: [] });
    expect((await post(token(mo), { v: 1, op: "may_see", refs: [`record/${rec.open}`] })).status).toBe(400);
    expect((await post(token(mo), { v: 1, op: "may_see", refs: ["deal/dl_1abc"] })).status).toBe(400);
  });
});

describe("who is refused", () => {
  it("ATTACK: a guest grant never borrows a member, and a person is never resolved by address", async () => {
    expect(await maySee(token(mo, { appRole: "guest" }))).toEqual([]);
    // Mo's address, the guest's id: the guest, who sees nothing.
    expect(await maySee(token(mo, { appUserId: guest.principal.id }))).toEqual([]);
    expect((await post(token(mo, { appUserId: null }), { v: 1, op: "may_see", refs: allRefs() })).status).toBe(401);
    expect(await maySee(token(mo, { appUserId: "usr_mo" }))).toEqual([]);
  });

  it("a switched-off person and one the access feed turned away see nothing", async () => {
    const gone = await makePrincipal(seed, { name: "Gone" });
    await withCommandTx((tx) => setPrincipalActive(tx, seed.system, { principalId: gone.principal.id, active: false }));
    expect(await maySee(token(gone))).toEqual([]);
    const denied = await makePrincipal(seed, { name: "Denied" });
    expect(await maySee(token(denied))).toEqual(["archived", "done", "open"]);
    feed.push({ kind: "granted", externalUserId: denied.principal.id }, { kind: "revoked", externalUserId: denied.principal.id });
    resetAccessFeedForTests();
    expect(await maySee(token(denied))).toEqual([]);
  });

  it("ATTACK: only a reader token, for Sechura, for the operation the body names, from a granted asker, once", async () => {
    const body = { v: 1, op: "may_see", refs: allRefs() };
    expect((await post(null, body)).status).toBe(401);
    // The right words, signed by somebody else's key.
    expect((await post(token(mo, { key: generateKeyPairSync("ed25519").privateKey }), body)).status).toBe(401);
    expect((await post(token(mo, { op: "find" }), body)).status).toBe(401);
    expect((await post(token(mo, { aud: "corsac" }), body)).status).toBe(401);
    expect((await post(token(mo, { typ: "JWT" }), body)).status).toBe(401);
    expect((await post(token(mo, { typ: SUITE_MCP_TOKEN_TYP }), body)).status).toBe(401);
    // Swift reads material of other products; Sechura itself only asks Library. Neither may ask Sechura.
    expect((await post(token(mo, { azp: "growth" }), body)).status).toBe(401);
    expect((await post(token(mo, { azp: "sechura" }), body)).status).toBe(401);
    expect((await post(token(mo, { op: "material" }), { v: 1, op: "material", ref: refOf(rec.open) })).status).toBe(400);
    const once = token(mo);
    expect((await post(once, body)).status).toBe(200);
    expect((await post(once, body)).status).toBe(401);
  });

  it("is off, 503, while this install does not sign in through Foxden Admin", async () => {
    const res = await serveSuiteRead(new Request(`${ORIGIN}/api/suite/read`, { method: "POST", body: "{}" }), null, ORIGIN);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });
});

it("sends no email to somebody Admin suspended, even while they are still active here", async () => {
  const mailed = () => withReadSnapshot(async (tx) => [
    (await buildDigest(tx, mo.principal.id, "daily"))?.to ?? null,
    (await peopleAddresses(tx, seed.workspaceId, [mo.principal.id])).map((p) => p.email),
  ]);
  const task = await makeType(seed, "task", "TSK", [{ key: "who", name: "Who", type: "person" }, { key: "due", name: "Due", type: "date" }]);
  await makeBoard(seed, task.id, "due");
  await run(seed.admin, (ctx) => createRecord(ctx, { board: "due", title: "Mo's job", values: { who: mo.principal.id, due: "2026-01-01" } }));
  feed.push({ kind: "granted", externalUserId: mo.principal.id });
  expect(await mailed()).toEqual([mo.principal.email, [mo.principal.email]]);
  feed.push({ kind: "revoked", externalUserId: mo.principal.id });
  resetAccessFeedForTests();
  expect(await mailed()).toEqual([null, []]);
});

it("tells Admin a link to a private board without its name, and stops it once", async () => {
  await withCommandTx(async (tx) => {
    await setPublicLinksEnabled(tx, { ...seed.admin, recentAuth: true }, true);
    await createView(tx, seed.system, { board: "secret", key: "shared", name: "Shared", kind: "table", definition: { filter: null, sort: [], groupBy: null, columns: ["title"] } });
    const view = { board: "secret", view: "shared" };
    const { definitionHash } = await shareState(tx, owner, view);
    await createPublicLink(tx, { ...owner, recentAuth: true }, { ...view, definitionHash });
  });
  const { entries: [link], total } = await readOutsideShares(10);
  expect([total, link!.kind, link!.title, link!.manage]).toEqual([1, "board_link", null, "/settings/sharing"]);
  const stop = () => stopOutsideShare({ v: 1, app: "sechura", kind: "board_link", id: link!.id, by: { email: "boss@fixture.test", name: null } });
  expect([await stop(), await stop()]).toEqual(["stopped", "already"]);
  expect(await readOutsideShares(10)).toEqual({ entries: [], total: 0 });
});
