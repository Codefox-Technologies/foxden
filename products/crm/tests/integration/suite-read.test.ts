import { SignJWT, calculateJwkThumbprint, exportJWK, generateKeyPair } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { SUITE_READ_TOKEN_TYP } from "@codefox/shared/auth/reader-token.ts";
import { readSuiteAnswer, type SuiteReadRequest } from "@codefox/shared/contracts/suite-graph.ts";
import { newId } from "@/common/ids";

/**
 * Fennec answers the suite graph's find and may-see (Library phase 4,
 * `/api/suite/read`), against the real database, with reader-bound tokens
 * signed here by a local Ed25519 key served as Admin's JWKS.
 *
 * Fennec has no per-record visibility, so "may see" is "is an active member
 * Admin lets in, and the record exists", except a confidential document, which
 * only those the confidential setting lets see it may see. The leak tests are
 * the plan's: a token for another organisation's user, a switched-off user and
 * a user Admin's access decision denies each see nothing.
 *
 * Only the issuer and the access decision are faked; everything under them is real.
 */

const ISSUER = "https://admin.suite-read.test";
const fake = vi.hoisted(() => ({ issuer: true, denied: new Set<string>() }));

vi.mock("@/config/env", async (original) => {
  const real = await original<typeof import("@/config/env")>();
  return {
    ...real,
    codefoxAuthConfig: () => (fake.issuer ? { issuer: "https://admin.suite-read.test", clientId: "fennec", redirectUri: "http://localhost:3000/api/auth/codefox/callback" } : null),
  };
});
vi.mock("@/modules/access/feed", async (original) => {
  const real = await original<typeof import("@/modules/access/feed")>();
  return {
    ...real,
    decideAccess: async (userId: string) =>
      fake.denied.has(userId) ? { allow: false, wouldDeny: true, reason: "grant_revoked" } : { allow: true, wouldDeny: false, reason: null },
  };
});

describe("Fennec's suite read", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let settings: typeof import("@/modules/settings/registry");
  let docs: typeof import("@/modules/client-record/documents");
  let POST: typeof import("@/app/api/suite/read/route").POST;

  let privateKey: CryptoKey;
  let kid: string;

  const word = `zq${newId("w").slice(-10)}`;
  const ids = {
    admin: newId("usr"),
    member: newId("usr"),
    off: newId("usr"),
    denied: newId("usr"),
    company: newId("cmp"),
    contact: newId("cnt"),
    deal: newId("dl"),
  };
  const docIds: Record<"plain" | "secret" | "retired" | "internal" | "flagged", string> = { plain: "", secret: "", retired: "", internal: "", flagged: "" };
  /** The version each pinnable document should be pinned by. */
  const versions: Record<"plain" | "flagged", { id: string; sha256: string }> = { plain: { id: "", sha256: "" }, flagged: { id: "", sha256: "" } };
  const crowd: string[] = Array.from({ length: 24 }, () => newId("cmp"));
  let brandId: string;
  let pipelineId: string;
  let stageId: string;

  async function token(opts: { appUserId: string; op: "find" | "may_see"; orgId?: string; aud?: string }) {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      email: "reader@codefox.test",
      name: "Reader",
      orgId: opts.orgId ?? "org_codefox_test",
      app_user_id: opts.appUserId,
      app_role: "member",
      grants: [{ app: "fennec", role: "member" }, { app: "library", role: "member" }],
      azp: "library",
      op: opts.op,
    })
      .setProtectedHeader({ alg: "EdDSA", kid, typ: SUITE_READ_TOKEN_TYP })
      .setIssuer(ISSUER)
      .setAudience(opts.aud ?? "fennec")
      .setSubject(`idn_${opts.appUserId}`)
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .setJti(crypto.randomUUID())
      .sign(privateKey);
  }

  async function call(body: unknown, bearer: string | null) {
    const res = await POST(
      new Request("http://localhost:3000/api/suite/read", {
        method: "POST",
        headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    return { status: res.status, text: await res.text() };
  }

  /** Asks as `appUserId`, with a token minted for the body's operation, and reads the answer as Library does. */
  async function ask(appUserId: string, request: SuiteReadRequest, over: { orgId?: string } = {}) {
    const res = await call(request, await token({ appUserId, op: request.op, ...over }));
    return { ...res, records: readSuiteAnswer(JSON.parse(res.text), { app: "fennec", request }) };
  }

  const maySee = (refs: string[]): SuiteReadRequest => ({ v: 1, op: "may_see", refs });
  const find = (q: string, extra: { types?: string[]; limit?: number } = {}): SuiteReadRequest => ({ v: 1, op: "find", q, limit: extra.limit ?? 20, ...(extra.types ? { types: extra.types } : {}) });
  const every = () => [`company/${ids.company}`, `contact/${ids.contact}`, `deal/${ids.deal}`, `document/${docIds.plain}`, `document/${docIds.secret}`];

  beforeAll(async () => {
    const pair = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
    privateKey = pair.privateKey as CryptoKey;
    const jwk = await exportJWK(pair.publicKey);
    kid = await calculateJwkThumbprint(jwk);
    const jwks = JSON.stringify({ keys: [{ ...jwk, kid, alg: "EdDSA", use: "sig" }] });
    vi.stubGlobal("fetch", async (url: string | URL | Request) =>
      String(url instanceof Request ? url.url : url) === `${ISSUER}/.well-known/jwks.json`
        ? new Response(jwks, { status: 200, headers: { "content-type": "application/json" } })
        : new Response("not here", { status: 404 }),
    );

    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    settings = await import("@/modules/settings/registry");
    docs = await import("@/modules/client-record/documents");
    ({ POST } = await import("@/app/api/suite/read/route"));

    await db.insert(schema.users).values([
      { id: ids.admin, email: `${ids.admin}@codefox.test`, name: "Ada Admin", role: "admin" },
      { id: ids.member, email: `${ids.member}@codefox.test`, name: "Mo Member", role: "member" },
      { id: ids.off, email: `${ids.off}@codefox.test`, name: "Off Member", role: "member", disabledAt: new Date() },
      { id: ids.denied, email: `${ids.denied}@codefox.test`, name: "Denied Member", role: "member" },
    ]);
    fake.denied.add(ids.denied);
    brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Suite Read Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Suite Read Pipeline" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Proposal sent", slug: "proposal-sent", position: 0 });
    await db.insert(schema.companies).values({ id: ids.company, name: `Apex Rigging ${word}`, website: "https://www.apex-rigging.example/about" });
    const email = `willem.${word}@apex-rigging.example`;
    await db.insert(schema.contacts).values({ id: ids.contact, firstName: "Willem", lastName: `Steyn ${word}`, email, normalizedEmail: email, source: "outbound", companyId: ids.company });
    await db.insert(schema.deals).values({ id: ids.deal, pipelineId, stageId, contactId: ids.contact, companyId: ids.company, status: "open", title: `Apex data platform ${word}` });
    const admin = { userId: ids.admin, role: "admin" };
    docIds.plain = (await docs.addDocument(db, admin, { companyId: ids.company, dealId: ids.deal, title: `Proposal ${word}`, text: "The proposal.", audience: "client" })).id;
    docIds.secret = (await docs.addDocument(db, admin, { companyId: ids.company, title: `Pricing floor ${word}`, text: "The floor.", confidential: true })).id;
    docIds.retired = (await docs.addDocument(db, admin, { companyId: ids.company, title: `Old brief ${word}`, text: "Old." })).id;
    await db.update(schema.documents).set({ status: "retired" }).where(eq(schema.documents.id, docIds.retired));
    // Two more, titled without the word so the title finds above do not see them: found by their ids.
    docIds.internal = (await docs.addDocument(db, admin, { companyId: ids.company, title: "Our side only", text: "Notes.", audience: "internal" })).id;
    const handover = await docs.addDocument(db, admin, { companyId: ids.company, title: "Handover", text: "Handover, version one.", audience: "client" });
    docIds.flagged = handover.id;
    // Its second version carries a credential (which makes the document confidential and internal), marked open again by hand.
    await docs.addDocumentVersion(db, admin, { documentId: handover.id, text: "Handover\npassword: Tr0ub4dor&3xq\n" });
    await db.update(schema.documents).set({ confidential: false, audience: "client" }).where(eq(schema.documents.id, handover.id));
    const versionOf = async (id: string) => (await db.select({ id: schema.documentVersions.id, sha256: schema.documentVersions.sha256 }).from(schema.documentVersions).where(eq(schema.documentVersions.id, id)))[0]!;
    versions.plain = await versionOf((await db.select({ id: schema.documentVersions.id }).from(schema.documentVersions).where(eq(schema.documentVersions.documentId, docIds.plain)))[0]!.id);
    versions.flagged = await versionOf(handover.versionId);
    await db.insert(schema.companies).values(crowd.map((id, i) => ({ id, name: `Crowd ${word} ${i}` })));
    // These reads are written for a team that shows confidential documents to everyone; managers only is the default.
    await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "everyone", ids.admin));
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "everyone", ids.admin));
    await db.delete(schema.documents).where(inArray(schema.documents.id, Object.values(docIds)));
    await db.delete(schema.deals).where(eq(schema.deals.id, ids.deal));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, ids.contact));
    await db.delete(schema.companies).where(inArray(schema.companies.id, [ids.company, ...crowd]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.id, stageId));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, pipelineId));
    await db.delete(schema.brands).where(eq(schema.brands.id, brandId));
    await db.delete(schema.users).where(inArray(schema.users.id, [ids.admin, ids.member, ids.off, ids.denied]));
  });

  describe("may_see", () => {
    it("shows an active member every record that exists, each in Fennec's own words, and leaves out what does not", async () => {
      const { status, records } = await ask(ids.member, maySee([...every(), "deal/dl_doesnotexist", "company/cmp_doesnotexist"]));
      expect(status).toBe(200);
      expect(records).toEqual([
        { ref: `company/${ids.company}`, title: `Apex Rigging ${word}`, detail: "apex-rigging.example", url: `http://localhost:3000/companies/${ids.company}` },
        { ref: `contact/${ids.contact}`, title: `Willem Steyn ${word}`, detail: `Apex Rigging ${word}`, url: `http://localhost:3000/contacts/${ids.contact}` },
        { ref: `deal/${ids.deal}`, title: `Apex data platform ${word}`, detail: "Proposal sent", url: `http://localhost:3000/deals/${ids.deal}`, state: "open" },
        { ref: `document/${docIds.plain}`, title: `Proposal ${word}`, detail: `Apex Rigging ${word}`, url: `http://localhost:3000/deals/${ids.deal}#documents`, state: "draft" },
        // Confidential documents are everyone's by default, as every other record is.
        { ref: `document/${docIds.secret}`, title: `Pricing floor ${word}`, detail: `Apex Rigging ${word}`, url: `http://localhost:3000/companies/${ids.company}#documents`, state: "draft" },
      ]);
    });

    it("shows a confidential document to a manager and not to a member, where only managers see them", async () => {
      await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "admins", ids.admin));
      try {
        const asAdmin = await ask(ids.admin, maySee([`document/${docIds.secret}`, `document/${docIds.plain}`]));
        expect(asAdmin.records.map((r) => r.ref)).toEqual([`document/${docIds.secret}`, `document/${docIds.plain}`]);
        const asMember = await ask(ids.member, maySee([`document/${docIds.secret}`, `document/${docIds.plain}`]));
        expect(asMember.records.map((r) => r.ref)).toEqual([`document/${docIds.plain}`]);
        expect(asMember.text).not.toContain("Pricing floor");
      } finally {
        await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "everyone", ids.admin));
      }
    });
  });

  describe("leaks: a reader Fennec does not let in sees nothing", () => {
    it.each([
      ["a token for another organisation's user (no such person here)", () => ({ appUserId: newId("usr"), orgId: "org_elsewhere_example" })],
      ["a switched-off user", () => ({ appUserId: ids.off })],
      ["a user Admin's access decision denies", () => ({ appUserId: ids.denied })],
    ])("%s", async (_name, who) => {
      const { appUserId, orgId } = who() as { appUserId: string; orgId?: string };
      for (const request of [maySee(every()), find(word)]) {
        const res = await ask(appUserId, request, orgId ? { orgId } : {});
        expect(res.status).toBe(401);
        expect(JSON.parse(res.text)).toEqual({ error: "unauthorized" });
        expect(res.records).toEqual([]);
        expect(res.text).not.toContain(word);
      }
    });

    it("refuses a token used for another operation, twice, for another product, or none at all", async () => {
      const forFind = await token({ appUserId: ids.member, op: "find" });
      expect((await call(maySee(every()), forFind)).status).toBe(401);
      const once = await token({ appUserId: ids.member, op: "may_see" });
      expect((await call(maySee(every()), once)).status).toBe(200);
      expect(await call(maySee(every()), once)).toEqual({ status: 401, text: JSON.stringify({ error: "unauthorized" }) });
      expect((await call(maySee(every()), await token({ appUserId: ids.member, op: "may_see", aud: "corsac" }))).status).toBe(401);
      expect((await call(maySee(every()), null)).status).toBe(401);
    });

    it("refuses a body it cannot read, or one naming another product's records, before it looks at the token", async () => {
      const bearer = await token({ appUserId: ids.member, op: "may_see" });
      expect(await call("{not json", bearer)).toEqual({ status: 400, text: JSON.stringify({ error: "invalid_body" }) });
      expect((await call(maySee(["meeting/m_abcdefghijkl"]), bearer)).status).toBe(400);
      expect((await call({ v: 1, op: "find", q: word, limit: 21 }, bearer)).status).toBe(400);
    });

    it("is off (503) while central sign-in is not configured", async () => {
      fake.issuer = false;
      try {
        expect(await call(maySee(every()), await token({ appUserId: ids.member, op: "may_see" }))).toEqual({ status: 503, text: JSON.stringify({ error: "not_configured" }) });
      } finally {
        fake.issuer = true;
      }
    });
  });

  describe("find", () => {
    it("answers at most 20 records, and only of the types asked for", async () => {
      const all = await ask(ids.member, find(word));
      expect(all.records.length).toBe(20);
      const types = new Set(all.records.map((r) => r.ref.split("/")[0]));
      // The types take turns, so the 25 companies do not crowd out the rest.
      expect([...types].sort()).toEqual(["company", "contact", "deal", "document"]);
      const raw = JSON.parse(all.text).records as Array<{ ref: string }>;
      expect(raw.length).toBeLessThanOrEqual(20);

      const companies = await ask(ids.member, find(word, { types: ["company"], limit: 20 }));
      expect(companies.records.length).toBe(20);
      expect(companies.records.every((r) => r.ref.startsWith("company/"))).toBe(true);

      for (const type of ["deal", "contact", "document"]) {
        const only = await ask(ids.member, find(word, { types: [type], limit: 5 }));
        expect(only.records.length, type).toBeGreaterThan(0);
        expect((JSON.parse(only.text).records as Array<{ ref: string }>).every((r) => r.ref.startsWith(`${type}/`)), type).toBe(true);
      }
      expect((await ask(ids.member, find(word, { types: ["deal"], limit: 5 }))).records.map((r) => r.ref)).toEqual([`deal/${ids.deal}`]);
    });

    describe("a document's pin, for a Library room", () => {
      const pinOf = async (who: string, id: string) => {
        const { records } = await ask(who, find(id, { types: ["document"] }));
        expect(records.map((r) => r.ref), id).toEqual([`document/${id}`]);
        return records[0]!.pin;
      };

      it("answers a client document's latest version and its SHA-256, found by its id", async () => {
        expect(await pinOf(ids.member, docIds.plain)).toEqual({ version: versions.plain.id, sha256: versions.plain.sha256 });
        expect(versions.plain.sha256).toMatch(/^[a-f0-9]{64}$/);
        // A title search answers the same pin.
        const byTitle = await ask(ids.member, find(`Proposal ${word}`, { types: ["document"] }));
        expect(byTitle.records.find((r) => r.ref === `document/${docIds.plain}`)?.pin).toEqual({ version: versions.plain.id, sha256: versions.plain.sha256 });
      });

      it("pins the latest version that may go outside, never one holding a credential", async () => {
        expect(await pinOf(ids.member, docIds.flagged)).toEqual({ version: versions.flagged.id, sha256: versions.flagged.sha256 });
      });

      it("answers no pin for an internal or a confidential document, and never finds a retired one", async () => {
        expect(await pinOf(ids.member, docIds.internal)).toBeUndefined();
        expect(await pinOf(ids.admin, docIds.secret)).toBeUndefined();
        expect((await ask(ids.member, find(docIds.retired, { types: ["document"] }))).records).toEqual([]);
      });

      it("answers no pin while client documents are kept in Library", async () => {
        const [before] = await db.select().from(schema.appSettings).where(eq(schema.appSettings.key, "client_documents_in"));
        await db.insert(schema.appSettings).values({ key: "client_documents_in", value: "library" }).onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "library" } });
        try {
          expect(await pinOf(ids.member, docIds.plain)).toBeUndefined();
        } finally {
          if (before) await db.update(schema.appSettings).set({ value: before.value }).where(eq(schema.appSettings.key, "client_documents_in"));
          else await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "client_documents_in"));
        }
        expect(await pinOf(ids.member, docIds.plain)).toBeDefined();
      });

      it("never answers one on may_see, nor on a record that is not a document", async () => {
        const seen = JSON.parse((await call(maySee([`document/${docIds.plain}`, `deal/${ids.deal}`]), await token({ appUserId: ids.member, op: "may_see" }))).text) as { records: Array<Record<string, unknown>> };
        expect(seen.records.map((r) => r.ref)).toEqual([`document/${docIds.plain}`, `deal/${ids.deal}`]);
        expect(seen.records.every((r) => !("pin" in r))).toBe(true);
        const found = JSON.parse((await call(find(word), await token({ appUserId: ids.member, op: "find" }))).text) as { records: Array<Record<string, unknown>> };
        expect(found.records.filter((r) => "pin" in r).map((r) => r.ref)).toEqual([`document/${docIds.plain}`]);
      });
    });

    it("finds documents by title under the confidential rule, and never a retired one", async () => {
      const everyone = await ask(ids.member, find(word, { types: ["document"], limit: 10 }));
      expect(everyone.records.map((r) => r.ref).sort()).toEqual([`document/${docIds.plain}`, `document/${docIds.secret}`].sort());
      await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "admins", ids.admin));
      try {
        expect((await ask(ids.member, find(word, { types: ["document"], limit: 10 }))).records.map((r) => r.ref)).toEqual([`document/${docIds.plain}`]);
        expect((await ask(ids.admin, find(word, { types: ["document"], limit: 10 }))).records.map((r) => r.ref).sort()).toEqual([`document/${docIds.plain}`, `document/${docIds.secret}`].sort());
      } finally {
        await db.transaction((tx) => settings.setSetting(tx, "confidential_documents_visible_to", "everyone", ids.admin));
      }
    });
  });
});
