import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { fennecDocumentMoveSchema, verifyFennecToLibrary, type FennecDocumentMove } from "@codefox/shared/contracts/library-fennec.ts";
import { newId } from "@/common/ids";

const SECRET = "library-fennec-integration-secret-0123456789";
process.env.LIBRARY_FENNEC_SECRET = SECRET;
process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "example.test";

/**
 * Moving Fennec's documents into Library (phase 2), against a real database:
 * three versions go as three references, oldest first, with their times and
 * hashes, and each reference fetches through the shared `fetchFile` from this
 * product's own file route, hash checked; a rerun moves nothing twice; a run
 * that fails partway resumes; a refused hash stops that document; a
 * confidential document moves marked so, with who opens it here, and one
 * refused for its space is tried again by the next run; credential-flagged and
 * retired documents stay; and the file route serves only a verified request
 * from Library, for this organisation, of a document that may leave.
 */
describe("moving documents into Library", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let registry: typeof import("@/modules/settings/registry");
  let docs: typeof import("@/modules/client-record/documents");
  let move: typeof import("@/modules/library/move-documents");
  let GET: typeof import("@/app/api/files/[objectId]/route").GET;

  const stamp = Date.now();
  const adminId = newId("usr");
  const memberId = newId("usr");
  const admin = { userId: adminId, role: "admin" };
  const companyId = newId("cmp");
  const ids = {} as Record<"proposal" | "secret" | "flagged" | "flaggedSecret" | "retired" | "first" | "second" | "tampered", string>;

  /** Library, as this test plays it: records each move it is sent, and answers with `answer`. */
  const sent: FennecDocumentMove[] = [];
  let answer: (m: FennecDocumentMove) => Response | Promise<Response> = (m) =>
    Response.json({ status: "moved", pageId: `pag_${m.document.id}`, url: `https://library.test.invalid/p/pag_${m.document.id}`, versions: m.versions.length });
  const library: typeof fetch = async (_url, init) => {
    const body = String(init!.body);
    expect(verifyFennecToLibrary({ rawBody: body, headers: new Headers(init!.headers as Record<string, string>), secret: SECRET })).toEqual({ ok: true });
    const m = fennecDocumentMoveSchema.parse(JSON.parse(body));
    sent.push(m);
    return answer(m);
  };

  /** The move jobs waiting, by document. */
  const jobs = async () =>
    db
      .select({ id: schema.jobOutbox.id, payload: schema.jobOutbox.payload })
      .from(schema.jobOutbox)
      .where(and(eq(schema.jobOutbox.kind, "library.document_move"), inArray(schema.jobOutbox.status, ["pending", "failed"])));
  /** Run one waiting job as the worker would, and mark it as the worker would. */
  const run = async (documentId: string) => {
    const [job] = (await jobs()).filter((j) => j.payload.documentId === documentId);
    expect(job, `a move is waiting for ${documentId}`).toBeDefined();
    try {
      const outcome = await move.deliverDocumentMove(job!.payload, db, library);
      await db.update(schema.jobOutbox).set({ status: "done", doneAt: new Date() }).where(eq(schema.jobOutbox.id, job!.id));
      return outcome;
    } catch (err) {
      await db.update(schema.jobOutbox).set({ status: "failed", lastError: String(err) }).where(eq(schema.jobOutbox.id, job!.id));
      throw err;
    }
  };
  const route = (objectId: string): typeof fetch => async (url, init) => GET(new Request(String(url), init), { params: Promise.resolve({ objectId }) });

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    registry = await import("@/modules/settings/registry");
    docs = await import("@/modules/client-record/documents");
    move = await import("@/modules/library/move-documents");
    ({ GET } = await import("@/app/api/files/[objectId]/route"));
    await db.insert(schema.users).values([
      { id: adminId, email: `avery.${stamp}@example.test`, name: `Avery Admin ${stamp}`, role: "admin" },
      { id: memberId, email: `morgan.${stamp}@example.test`, name: `Morgan Member ${stamp}`, role: "member" },
    ]);
    await db.insert(schema.companies).values({ id: companyId, name: `Moving Client ${stamp}` });
    // Made while documents are kept here, as an instance's existing documents are.
    const pdf = (n: number) => Buffer.from(`%PDF-1.7\n% version ${n} ${stamp}\n`);
    const proposal = await docs.addDocument(db, { userId: memberId, role: "member" }, { companyId, title: "Proposal", bytes: pdf(1), fileName: "proposal.pdf", contentType: "application/pdf" });
    await docs.addDocumentVersion(db, admin, { documentId: proposal.id, bytes: pdf(2), fileName: "proposal-v2.pdf", note: "After the call" });
    await docs.addDocumentVersion(db, admin, { documentId: proposal.id, text: "# Proposal\n\nVersion three, as text.\n" });
    ids.proposal = proposal.id;
    ids.secret = (await docs.addDocument(db, admin, { companyId, title: "Internal pricing", text: "Floor.", confidential: true })).id;
    // A credential on arrival makes it confidential; marked open again by hand, it still stays.
    ids.flagged = (await docs.addDocument(db, admin, { companyId, title: "Handover", text: "Handover\npassword: Tr0ub4dor&3xq\n" })).id;
    await db.update(schema.documents).set({ confidential: false }).where(eq(schema.documents.id, ids.flagged));
    // Left confidential, as the scan made it: it stays as well.
    ids.flaggedSecret = (await docs.addDocument(db, admin, { companyId, title: "Keys", text: "Keys\npassword: c0rrectH0rse&9zq\n" })).id;
    ids.retired = (await docs.addDocument(db, admin, { companyId, title: "Old brief", text: "Old.", status: "draft" })).id;
    await db.update(schema.documents).set({ status: "retired" }).where(eq(schema.documents.id, ids.retired));
    ids.first = (await docs.addDocument(db, admin, { companyId, title: "First", text: "One." })).id;
    ids.second = (await docs.addDocument(db, admin, { companyId, title: "Second", text: "Two." })).id;
    ids.tampered = (await docs.addDocument(db, admin, { companyId, title: "Tampered", text: "Three." })).id;
  });

  afterAll(async () => {
    await db.transaction((tx) => registry.setSetting(tx, "client_documents_in", "fennec", adminId));
    await db.transaction((tx) => registry.setSetting(tx, "confidential_documents_visible_to", "everyone", adminId));
    await db.delete(schema.jobOutbox).where(inArray(schema.jobOutbox.kind, ["library.company_event", "library.document_move"]));
    const all = Object.values(ids);
    await db.delete(schema.documents).where(inArray(schema.documents.id, all));
    for (const id of all) await rm(path.join("uploads", "documents", id), { recursive: true, force: true });
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
  });

  it("refuses until documents live in Library, and to anyone but a manager", async () => {
    await expect(move.moveDocumentsToLibrary(db, admin)).rejects.toThrow("set it to library first");
    await db.transaction((tx) => registry.setSetting(tx, "client_documents_in", "library", adminId));
    await expect(move.moveDocumentsToLibrary(db, { userId: memberId, role: "member" })).rejects.toThrow("Only a manager");
  });

  it("queues each document that may move, once, and says what stays", async () => {
    const report = await move.moveDocumentsToLibrary(db, admin);
    const queued = (await jobs()).map((j) => j.payload.documentId);
    for (const id of [ids.proposal, ids.secret, ids.first, ids.second, ids.tampered]) expect(queued).toContain(id);
    for (const id of [ids.flagged, ids.flaggedSecret, ids.retired]) expect(queued).not.toContain(id);
    expect(report.keptInFennec.credentialFound).toBeGreaterThanOrEqual(2);
    expect(report.keptInFennec.retired).toBeGreaterThanOrEqual(1);
    // Again: nothing new is queued, and the waiting ones are counted as waiting.
    const again = await move.moveDocumentsToLibrary(db, admin);
    expect(again.queued).toBe(0);
    expect(again.waiting).toBe(report.queued + report.waiting);
    expect((await jobs()).filter((j) => j.payload.documentId === ids.proposal)).toHaveLength(1);
  });

  it("sends three versions as three references, oldest first, with their times, authors and hashes", async () => {
    expect(await run(ids.proposal)).toBe("moved: 3 versions");
    const m = sent.at(-1)!;
    const versions = await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.documentId, ids.proposal)).orderBy(schema.documentVersions.version);
    expect(m.versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(m.versions.map((v) => v.createdAt)).toEqual(versions.map((v) => v.createdAt.toISOString()));
    expect(m.versions.map((v) => v.file.objectId)).toEqual(versions.map((v) => v.id));
    expect(m.versions[0]!.author).toEqual({ email: `morgan.${stamp}@example.test`, name: `Morgan Member ${stamp}` });
    expect(m.versions[1]!.note).toBe("After the call");
    expect(m.versions.slice(0, 2).map((v) => v.file.sha256)).toEqual(versions.slice(0, 2).map((v) => v.sha256));
    expect(m).toMatchObject({ orgId: "org_example_test", company: { id: companyId }, document: { id: ids.proposal, confidential: false }, movedBy: { email: `avery.${stamp}@example.test` } });
    // Each reference fetches from this product's own route, as Library fetches it, and hashes to what it says.
    for (const v of m.versions) {
      const got = await fetchFile({ ref: v.file, app: "library", secret: SECRET, origin: new URL(v.file.href).origin, fetchImpl: route(v.file.objectId) });
      expect(got.ok, v.file.filename).toBe(true);
    }
    const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, ids.proposal));
    expect(doc).toMatchObject({ libraryPageId: `pag_${ids.proposal}`, libraryPageUrl: `https://library.test.invalid/p/pag_${ids.proposal}` });
    expect(doc!.libraryMovedAt).toBeInstanceOf(Date);
  });

  it("a moved document reads as before, says where it went, and refuses a write with a pointer to its page", async () => {
    const { rows } = await docs.listDocuments(db, admin, { companyId });
    expect(rows.find((r) => r.id === ids.proposal)?.movedTo).toBe(`https://library.test.invalid/p/pag_${ids.proposal}`);
    expect((await docs.getDocument(db, admin, { id: ids.proposal })).version).toBe(3);
    await expect(db.transaction((tx) => docs.updateDocument(tx, admin, { documentId: ids.proposal, title: "Renamed" }))).rejects.toThrow("moved to Vulpes (https://library.test.invalid/p/");
    await expect(docs.addDocumentVersion(db, admin, { documentId: ids.proposal, text: "v4" })).rejects.toThrow("moved to Vulpes");
  });

  it("a run that fails partway resumes: the failed document waits, the rest move, nothing moves twice", async () => {
    answer = () => {
      throw new TypeError("fetch failed");
    };
    await expect(run(ids.first)).rejects.toThrow(/Vulpes unreachable/);
    answer = (m) => Response.json({ status: "moved", pageId: `pag_${m.document.id}`, url: `https://library.test.invalid/p/pag_${m.document.id}`, versions: m.versions.length });
    expect(await run(ids.second)).toBe("moved: 1 versions");
    const report = await move.moveDocumentsToLibrary(db, admin);
    expect(report.queued).toBe(0);
    // The outbox tries the failed one again; it moves then.
    expect(await run(ids.first)).toBe("moved: 1 versions");
    const before = sent.length;
    expect((await move.moveDocumentsToLibrary(db, admin)).queued).toBe(0);
    expect(sent.length).toBe(before);
  });

  it("a refused hash stops that document: it is recorded, listed, and never queued again", async () => {
    answer = () => Response.json({ status: "refused", code: "hash_mismatch", message: "Version 1's bytes did not match their hash." });
    expect(await run(ids.tampered)).toBe("refused: hash_mismatch");
    const [doc] = await db.select().from(schema.documents).where(eq(schema.documents.id, ids.tampered));
    expect(doc).toMatchObject({ libraryRefusalCode: "hash_mismatch", libraryPageId: null });
    const report = await move.moveDocumentsToLibrary(db, admin);
    expect(report.queued).toBe(0);
    expect(report.refusals).toContainEqual({ documentId: ids.tampered, title: "Tampered", code: "hash_mismatch", message: "Version 1's bytes did not match their hash." });
  });

  it("a confidential document goes marked confidential, saying who opens it here; refused for its space, the next run tries it again", async () => {
    // Shown to admins only here: Library is told so, and this Library finds the space too wide.
    await db.transaction((tx) => registry.setSetting(tx, "confidential_documents_visible_to", "admins", adminId));
    answer = () => Response.json({ status: "refused", code: "space_too_wide", message: "Its client space is read by every member." });
    expect(await run(ids.secret)).toBe("refused: space_too_wide");
    expect(sent.at(-1)!.document).toMatchObject({ id: ids.secret, confidential: true, visibleTo: "admins" });
    const [refusedDoc] = await db.select().from(schema.documents).where(eq(schema.documents.id, ids.secret));
    expect(refusedDoc).toMatchObject({ libraryRefusalCode: "space_too_wide", libraryPageId: null });

    // A manager narrows the space; the admin runs the move again, and it goes.
    const report = await move.moveDocumentsToLibrary(db, admin);
    expect(report.refusals).toContainEqual({ documentId: ids.secret, title: "Internal pricing", code: "space_too_wide", message: "Its client space is read by every member." });
    expect((await jobs()).map((j) => j.payload.documentId)).toContain(ids.secret);
    answer = (m) => Response.json({ status: "moved", pageId: `pag_${m.document.id}`, url: `https://library.test.invalid/p/pag_${m.document.id}`, versions: m.versions.length });
    expect(await run(ids.secret)).toBe("moved: 1 versions");
    const [movedDoc] = await db.select().from(schema.documents).where(eq(schema.documents.id, ids.secret));
    expect(movedDoc).toMatchObject({ libraryPageId: `pag_${ids.secret}`, libraryRefusalCode: null, libraryRefusal: null });

    // Shown to every member here, it says so.
    await db.transaction((tx) => registry.setSetting(tx, "confidential_documents_visible_to", "everyone", adminId));
    const open = (await docs.addDocument(db, admin, { companyId, title: "Margins", text: "Margins.", confidential: true })).id;
    await move.moveDocumentsToLibrary(db, admin);
    expect(await run(open)).toBe("moved: 1 versions");
    expect(sent.at(-1)!.document).toMatchObject({ id: open, confidential: true, visibleTo: "everyone" });
    await db.delete(schema.documents).where(eq(schema.documents.id, open));
  });

  it("a page Library names on another origin is never recorded", async () => {
    await db.update(schema.documents).set({ libraryRefusalCode: null, libraryRefusal: null }).where(eq(schema.documents.id, ids.tampered));
    await move.moveDocumentsToLibrary(db, admin);
    answer = (m) => Response.json({ status: "moved", pageId: "pag_x", url: "https://evil.test/p/x", versions: m.versions.length });
    await expect(run(ids.tampered)).rejects.toThrow("another origin");
    const [doc] = await db.select({ url: schema.documents.libraryPageUrl }).from(schema.documents).where(eq(schema.documents.id, ids.tampered));
    expect(doc?.url).toBeNull();
  });

  describe("the file route", () => {
    const versionOf = async (documentId: string) => (await db.select().from(schema.documentVersions).where(eq(schema.documentVersions.documentId, documentId)))[0]!;
    const refOf = async (documentId: string, orgId = "org_example_test") => {
      const v = await versionOf(documentId);
      return { orgId, app: "fennec" as const, objectId: v.id, filename: "x", contentType: v.contentType, bytes: v.sizeBytes, sha256: v.sha256, href: `http://localhost:3000/api/files/${v.id}` };
    };

    it("serves a verified request from Library", async () => {
      const ref = await refOf(ids.first);
      const got = await fetchFile({ ref, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(ref.objectId) });
      expect(got.ok).toBe(true);
    });

    it("refuses another app, a bad signature and another organisation", async () => {
      const ref = await refOf(ids.first);
      expect(await fetchFile({ ref, app: "cape", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(ref.objectId) })).toEqual({ ok: false, code: "unknown_app" });
      expect(await fetchFile({ ref, app: "library", secret: "another-secret-entirely-0123456789abcdef", origin: "http://localhost:3000", fetchImpl: route(ref.objectId) })).toEqual({ ok: false, code: "bad_signature" });
      const other = await refOf(ids.first, "org_other_test");
      expect(await fetchFile({ ref: other, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(other.objectId) })).toEqual({ ok: false, code: "org_mismatch" });
    });

    it("never hands over a version the scan found a credential in, nor a confidential document but for the move", async () => {
      for (const id of [ids.flagged, ids.flaggedSecret]) {
        const ref = await refOf(id);
        expect(await fetchFile({ ref, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(ref.objectId) })).toEqual({ ok: false, code: "not_exportable" });
      }
      // While documents are kept in Library, the move takes a confidential one; while they are kept here, nothing does.
      const secret = await refOf(ids.secret);
      expect((await fetchFile({ ref: secret, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(secret.objectId) })).ok).toBe(true);
      await db.transaction((tx) => registry.setSetting(tx, "client_documents_in", "fennec", adminId));
      expect(await fetchFile({ ref: secret, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route(secret.objectId) })).toEqual({ ok: false, code: "not_exportable" });
      await db.transaction((tx) => registry.setSetting(tx, "client_documents_in", "library", adminId));
      const missing = { ...(await refOf(ids.first)), objectId: "dcv_missing", href: "http://localhost:3000/api/files/dcv_missing" };
      expect(await fetchFile({ ref: missing, app: "library", secret: SECRET, origin: "http://localhost:3000", fetchImpl: route("dcv_missing") })).toEqual({ ok: false, code: "not_found" });
    });
  });

  it("a document retired after its move was queued stays here", async () => {
    const extra = (await docs.addDocument(db, admin, { companyId, title: "Will be retired", text: "Soon.", confidential: true })).id;
    await move.moveDocumentsToLibrary(db, admin);
    await db.update(schema.documents).set({ status: "retired" }).where(eq(schema.documents.id, extra));
    const before = sent.length;
    expect(await run(extra)).toMatch(/^skipped/);
    expect(sent.length).toBe(before);
    await db.delete(schema.documents).where(eq(schema.documents.id, extra));
  });
});
