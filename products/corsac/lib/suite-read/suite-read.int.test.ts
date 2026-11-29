import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { SUITE_READ_TOKEN_TYP } from "@codefox/shared/auth/reader-token.ts";
import { SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { appendEvent } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { artifactRevisions, auditEvents, documents, documentShares, recipients, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { createSuiteReadHandler } from "./handler";

/**
 * Corsac's find and may-see (Library phase 4, `app/api/suite/read`) against a
 * real Postgres, with reader-bound tokens signed here by a local Ed25519 key
 * served as the issuer's JWKS.
 *
 * The leak tests are the point: for each rung of the ladder (owner, `org`,
 * `admins`, `private`) and a share by address, find and may-see answer exactly
 * what the dashboard shows that person, and agree with each other. A signer who
 * is not a reader, a switched-off person, one the access feed denies and a
 * deleted document all come back as nothing, and so does every token that is
 * not this person's, for this product and this operation, once.
 */

const ISSUER = "https://admin.example.test";
const ORIGIN = "https://sign.example.test";
/** A word no other suite's documents carry, so find sees only this file's rows. */
const WORD = `ws5q${Date.now().toString(36)}`;

let privateKey: CryptoKey;
let kid: string;
let jwksFetch: typeof fetch;

const ids = { users: [] as string[], docs: [] as string[] };
const person = {} as Record<"owner" | "admin" | "member" | "sharee" | "signer" | "gone" | "denied", string>;
const doc = {} as Record<"org" | "admins" | "private" | "shared" | "signed" | "deleted" | "template", string>;

async function sign(opts: { op?: string; aud?: string; typ?: string; appUserId?: string; azp?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    email: "someone@example.test",
    name: "Someone",
    orgId: "org_codefox_ai",
    app_role: "member",
    grants: [{ app: "corsac", role: "member" }, { app: "library", role: "member" }],
    app_user_id: opts.appUserId ?? person.owner,
    azp: opts.azp ?? "library",
    op: opts.op ?? "may_see",
  })
    .setProtectedHeader({ alg: "EdDSA", kid, typ: opts.typ ?? SUITE_READ_TOKEN_TYP })
    .setIssuer(ISSUER)
    .setAudience(opts.aud ?? "corsac")
    .setSubject("idn_someone")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

let handler: (req: Request) => Promise<Response>;

const post = (token: string | null, body: unknown) =>
  new Request(`${ORIGIN}/api/suite/read`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const allRefs = () => Object.values(doc).map((id) => `document/${id}`);

async function maySee(who: string): Promise<string[]> {
  const res = await handler(post(await sign({ appUserId: who }), { v: 1, op: "may_see", refs: allRefs() }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { records: { ref: string }[] };
  return body.records.map((r) => r.ref.slice("document/".length)).sort();
}

async function find(who: string, q = WORD, limit = 20): Promise<string[]> {
  const res = await handler(post(await sign({ appUserId: who, op: "find" }), { v: 1, op: "find", q, limit }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { records: { ref: string }[] };
  return body.records.map((r) => r.ref.slice("document/".length)).sort();
}

const sorted = (...xs: string[]) => [...xs].sort();

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  const jwk = await exportJWK(pair.publicKey);
  kid = await calculateJwkThumbprint(jwk);
  const jwks = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
  jwksFetch = (async () => new Response(jwks, { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

  const seedUser = async (key: keyof typeof person, role: "admin" | "member", deactivatedAt: Date | null = null) => {
    const id = newId("usr");
    await db.insert(users).values({ id, email: `${key}-${id}@ws5.test`, name: key, role, deactivatedAt });
    ids.users.push(id);
    person[key] = id;
  };
  await seedUser("owner", "member");
  await seedUser("admin", "admin");
  await seedUser("member", "member");
  await seedUser("sharee", "member");
  await seedUser("signer", "member");
  await seedUser("gone", "admin", new Date());
  await seedUser("denied", "admin");

  const seedDoc = async (key: keyof typeof doc, visibility: string, over: Partial<typeof documents.$inferInsert> = {}) => {
    const id = newId("doc");
    await db.insert(documents).values({ id, kind: "document", title: `${WORD} ${key}`, ownerId: person.owner, visibility, ...over });
    ids.docs.push(id);
    doc[key] = id;
  };
  await seedDoc("org", "org");
  await seedDoc("admins", "admins");
  await seedDoc("private", "private");
  await seedDoc("shared", "private");
  await seedDoc("signed", "admins", { sentAt: new Date("2026-10-20T09:00:00Z"), completedAt: new Date("2026-10-28T09:00:00Z") });
  await seedDoc("deleted", "org", { deletedAt: new Date() });
  await seedDoc("template", "org", { kind: "template" });

  const sharee = (await db.select({ email: users.email }).from(users).where(inArray(users.id, [person.sharee])))[0]!;
  await db.insert(documentShares).values({ id: newId("shr"), documentId: doc.shared, email: sharee.email.toUpperCase(), createdBy: person.owner });
  const signer = (await db.select({ email: users.email }).from(users).where(inArray(users.id, [person.signer])))[0]!;
  await db.insert(recipients).values({ id: newId("rcp"), documentId: doc.signed, name: "Signer", email: signer.email, role: "signer" });

  handler = createSuiteReadHandler({
    issuer: () => ISSUER,
    origin: () => ORIGIN,
    fetchImpl: jwksFetch,
    decide: async (id) => ({ allow: id !== person.denied }),
  });
});

afterAll(async () => {
  await db.delete(documents).where(inArray(documents.id, ids.docs));
  await db.delete(users).where(inArray(users.id, ids.users));
});

describe("may-see and find: what each person may see, and nothing else", () => {
  it("the owner sees every document of theirs, at every rung, and never a deleted one or a template", async () => {
    const expected = sorted(doc.org, doc.admins, doc.private, doc.shared, doc.signed);
    expect(await maySee(person.owner)).toEqual(expected);
    expect(await find(person.owner)).toEqual(expected);
  });

  it("an admin sees org and admins documents, never another person's private one", async () => {
    const expected = sorted(doc.org, doc.admins, doc.signed);
    expect(await maySee(person.admin)).toEqual(expected);
    expect(await find(person.admin)).toEqual(expected);
  });

  it("a member sees org documents only", async () => {
    expect(await maySee(person.member)).toEqual([doc.org]);
    expect(await find(person.member)).toEqual([doc.org]);
  });

  it("a share by address opens a private document to that reader, whatever the address's case", async () => {
    const expected = sorted(doc.org, doc.shared);
    expect(await maySee(person.sharee)).toEqual(expected);
    expect(await find(person.sharee)).toEqual(expected);
  });

  it("a signer who is not a reader sees nothing of the paper they signed", async () => {
    expect(await maySee(person.signer)).toEqual([doc.org]);
    expect(await find(person.signer)).toEqual([doc.org]);
  });

  it("a switched-off person and one the access feed denies see nothing", async () => {
    for (const who of [person.gone, person.denied]) {
      expect(await maySee(who)).toEqual([]);
      expect(await find(who)).toEqual([]);
    }
  });

  it("a person Corsac does not know sees nothing", async () => {
    expect(await maySee("usr_nobody00000000")).toEqual([]);
  });

  it("names each record in the contract's words, on this origin", async () => {
    const res = await handler(post(await sign(), { v: 1, op: "may_see", refs: [`document/${doc.signed}`, `document/${doc.org}`] }));
    const body = (await res.json()) as { v: number; records: Record<string, unknown>[] };
    expect(body.v).toBe(1);
    expect(body.records).toContainEqual({
      ref: `document/${doc.signed}`,
      title: `${WORD} signed`,
      detail: "Signed 28 Oct 2026",
      url: `${ORIGIN}/documents/${doc.signed}`,
      state: "completed",
    });
    expect(body.records).toContainEqual(expect.objectContaining({ ref: `document/${doc.org}`, detail: null, state: "draft" }));
  });

  it("find matches the title's text, case aside, up to its limit", async () => {
    expect(await find(person.owner, `${WORD.toUpperCase()} SIGNED`)).toEqual([doc.signed]);
    expect(await find(person.owner, `${WORD}%`)).toEqual([]);
    expect(await find(person.owner, WORD, 2)).toHaveLength(2);
  });

  it("find matches a recipient's address too, only on documents the person may see", async () => {
    const signer = (await db.select({ email: users.email }).from(users).where(inArray(users.id, [person.signer])))[0]!;
    expect(await find(person.owner, signer.email.toUpperCase())).toEqual([doc.signed]);
    // The signer is no reader of the admins-rung document they signed, and a member is not either.
    expect(await find(person.signer, signer.email)).toEqual([]);
    expect(await find(person.member, signer.email)).toEqual([]);
  });
});

describe("find's pin, for a Vulpes Library room", () => {
  /** Titled with a word of their own, so the finds above never see them. */
  const PIN_WORD = `pin${Date.now().toString(36)}`;
  const pinned = {} as Record<"timestamped" | "sealing" | "failed" | "testMode" | "unsealed" | "out", string>;
  const shaOf = (n: number) => n.toString(16).padStart(64, "0");
  const revisionShas: Record<string, string> = {};

  const seed = async (key: keyof typeof pinned, revisions: number, over: Partial<typeof documents.$inferInsert> = {}) => {
    const id = newId("doc");
    await db.insert(documents).values({
      id,
      kind: "document",
      title: `${PIN_WORD} ${key}`,
      ownerId: person.owner,
      visibility: "org",
      sentAt: new Date("2026-10-20T09:00:00Z"),
      completedAt: new Date("2026-10-28T09:00:00Z"),
      ...over,
    });
    ids.docs.push(id);
    pinned[key] = id;
    for (let r = 1; r <= revisions; r++) {
      const sha256 = shaOf(ids.docs.length * 10 + r);
      await db.insert(artifactRevisions).values({ id: newId("art"), documentId: id, revision: r, kind: r === 1 ? "sealed" : "timestamped", sha256, fileKey: `artifacts/${id}/r${r}.pdf` });
      revisionShas[`${key}:${r}`] = sha256;
    }
  };

  beforeAll(async () => {
    await seed("timestamped", 2);
    // Sealed, and the instance timestamps (TSA on, its URLs set, not a test document): revision 2 is still to come.
    await seed("sealing", 1);
    await seed("failed", 1);
    await appendEvent(db, { documentId: pinned.failed, type: "timestamp_failed", payload: { tsaUrls: ["http://tsa.example.test"], error: "down" } });
    await seed("testMode", 1, { testMode: true });
    await seed("unsealed", 0);
    await seed("out", 0, { completedAt: null });
  });

  afterAll(async () => {
    const mine = Object.values(pinned);
    await db.delete(auditEvents).where(inArray(auditEvents.documentId, mine));
    await db.delete(artifactRevisions).where(inArray(artifactRevisions.documentId, mine));
  });

  async function records(op: "find" | "may_see", body: Record<string, unknown>) {
    const res = await handler(post(await sign({ op }), { v: 1, op, ...body }));
    expect(res.status).toBe(200);
    return ((await res.json()) as { records: Array<{ ref: string; pin?: unknown }> }).records;
  }
  const pinOf = async (id: string) => {
    const found = await records("find", { q: id, limit: 20 });
    expect(found.map((r) => r.ref), id).toEqual([`document/${id}`]);
    return found[0]!.pin;
  };

  it("answers a completed document's latest sealed revision once its timestamp revision is in, found by its id", async () => {
    expect(await pinOf(pinned.timestamped)).toEqual({ sha256: revisionShas["timestamped:2"] });
  });

  it("answers none while the timestamp revision is still to come, so the pin cannot move straight after", async () => {
    expect(await pinOf(pinned.sealing)).toBeUndefined();
  });

  it("answers the sealed revision where no timestamp revision will come: it failed, or the document is a test", async () => {
    expect(await pinOf(pinned.failed)).toEqual({ sha256: revisionShas["failed:1"] });
    expect(await pinOf(pinned.testMode)).toEqual({ sha256: revisionShas["testMode:1"] });
  });

  it("answers none for a completed document not yet sealed, or one that is not completed", async () => {
    expect(await pinOf(pinned.unsealed)).toBeUndefined();
    expect(await pinOf(pinned.out)).toBeUndefined();
    expect(await pinOf(doc.org)).toBeUndefined();
  });

  it("a title search answers the same pins, and may_see never carries one", async () => {
    const byTitle = await records("find", { q: PIN_WORD, limit: 20 });
    expect(byTitle.filter((r) => r.pin).map((r) => r.ref).sort()).toEqual(sorted(...[pinned.timestamped, pinned.failed, pinned.testMode].map((id) => `document/${id}`)));
    const seen = await records("may_see", { refs: Object.values(pinned).map((id) => `document/${id}`) });
    expect(seen).toHaveLength(Object.keys(pinned).length);
    expect(seen.every((r) => !("pin" in r))).toBe(true);
  });

  it("finds by id only what the person may see", async () => {
    const res = await handler(post(await sign({ op: "find", appUserId: person.member }), { v: 1, op: "find", q: doc.private, limit: 20 }));
    expect(((await res.json()) as { records: unknown[] }).records).toEqual([]);
  });
});

describe("the call itself", () => {
  const body = () => ({ v: 1, op: "may_see", refs: [`document/${doc.org}`] });

  it("is off while central sign-in is not configured", async () => {
    const off = createSuiteReadHandler({ issuer: () => null, origin: () => ORIGIN, fetchImpl: jwksFetch });
    const res = await off(post(await sign(), body()));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
  });

  it("refuses a call with no token, and a body it cannot read or naming another product's records", async () => {
    expect((await handler(post(null, body()))).status).toBe(401);
    expect((await handler(post(await sign(), "{not json"))).status).toBe(400);
    const res = await handler(post(await sign(), { v: 1, op: "may_see", refs: ["deal/dl_apex"] }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_body" });
  });

  it("takes a token once, for this product, for the body's operation, from Library", async () => {
    const token = await sign();
    expect((await handler(post(token, body()))).status).toBe(200);
    const again = await handler(post(token, body()));
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "unauthorized" });

    for (const bad of [
      await sign({ aud: "fennec" }),
      await sign({ op: "find" }),
      await sign({ azp: "fennec" }),
      await sign({ typ: "JWT" }),
      await sign({ typ: SUITE_MCP_TOKEN_TYP }),
    ]) {
      expect((await handler(post(bad, body()))).status).toBe(401);
    }
  });
});
