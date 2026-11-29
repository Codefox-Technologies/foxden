import { rm } from "node:fs/promises";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { claimedFilingSource, libraryFilingSchema, verifyLibraryFiling, type LibraryFiling } from "@codefox/shared/contracts/library-filing.ts";
import { newId } from "@/common/ids";

const SECRET = "library-fennec-filing-secret-0123456789abc";
process.env.LIBRARY_FENNEC_SECRET = SECRET;
process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "example.test";

/**
 * Filing a copy of each new document version in Library while documents live
 * here, against a real database:
 * nothing is queued until an admin turns it on; then each new version is
 * queued once, in the transaction that wrote it, and a confidential or
 * credential-flagged one never is; the job sends the shared filing, signed
 * with the pair's secret, and a stand-in Library (checking exactly as
 * Library's `/api/suite/documents` does) fetches the version back through this
 * product's own file route and checks it by hash. Library's own half is
 * `products/library/lib/integrations/suite/filing.int.test.ts`.
 */
describe("filing documents in Library", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let registry: typeof import("@/modules/settings/registry");
  let docs: typeof import("@/modules/client-record/documents");
  let filing: typeof import("@/modules/library/filing");
  let GET: typeof import("@/app/api/files/[objectId]/route").GET;

  const stamp = Date.now();
  const adminId = newId("usr");
  const admin = { userId: adminId, role: "admin" };
  const companyId = newId("cmp");
  const made: string[] = [];

  /** Library, as this test plays it: checks the door, fetches the file through Fennec's route, records both. */
  const filed: Array<{ filing: LibraryFiling; bytes: Uint8Array }> = [];
  let down = false;
  const library: typeof fetch = async (url, init) => {
    if (down) throw new TypeError("fetch failed");
    expect(String(url)).toBe("https://library.test.invalid/api/suite/documents");
    const headers = new Headers(init!.headers as Record<string, string>);
    const raw = String(init!.body);
    expect(claimedFilingSource(headers)).toBe("fennec");
    expect(verifyLibraryFiling({ rawBody: raw, headers, secret: SECRET })).toEqual({ ok: true });
    const f = libraryFilingSchema.parse(JSON.parse(raw));
    const fennec: typeof fetch = async (u, i) => GET(new Request(String(u), i), { params: Promise.resolve({ objectId: f.file.objectId }) });
    const got = await fetchFile({ ref: f.file, app: "library", secret: SECRET, origin: new URL(f.file.href).origin, fetchImpl: fennec });
    if (!got.ok) return Response.json({ status: "refused", code: "not_exportable", message: got.code });
    filed.push({ filing: f, bytes: got.bytes });
    return Response.json({ status: "filed", pageId: `pag_${f.document.id}`, url: `https://library.test.invalid/p/pag_${f.document.id}`, version: f.document.version });
  };

  const jobs = async (documentId: string) =>
    (await db.select({ id: schema.jobOutbox.id, payload: schema.jobOutbox.payload }).from(schema.jobOutbox).where(and(eq(schema.jobOutbox.kind, "library.file"), eq(schema.jobOutbox.status, "pending")))).filter(
      (j) => j.payload.documentId === documentId,
    );
  const set = (key: "file_documents_in_library" | "client_documents_in", value: string) => db.transaction((tx) => registry.setSetting(tx, key, value, adminId));
  const add = async (input: Parameters<typeof docs.addDocument>[2]) => {
    const r = await docs.addDocument(db, admin, input);
    made.push(r.id);
    return r;
  };

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    registry = await import("@/modules/settings/registry");
    docs = await import("@/modules/client-record/documents");
    filing = await import("@/modules/library/filing");
    ({ GET } = await import("@/app/api/files/[objectId]/route"));
    await db.insert(schema.users).values({ id: adminId, email: `avery.${stamp}@example.test`, name: `Avery Admin ${stamp}`, role: "admin" });
    await db.insert(schema.companies).values({ id: companyId, name: `Filing Client ${stamp}` });
  });

  afterAll(async () => {
    await set("file_documents_in_library", "no");
    await set("client_documents_in", "fennec");
    await db.delete(schema.jobOutbox).where(inArray(schema.jobOutbox.kind, ["library.file", "library.company_event"]));
    await db.delete(schema.documents).where(inArray(schema.documents.id, made));
    for (const id of made) await rm(path.join("uploads", "documents", id), { recursive: true, force: true });
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
  });

  it("is off by default: a new document queues nothing", async () => {
    const r = await add({ companyId, title: "Before", text: "Saved before filing was on." });
    expect(await jobs(r.id)).toHaveLength(0);
  });

  it("queues each new version once, and never a confidential or credential-flagged one", async () => {
    await set("file_documents_in_library", "yes");
    const proposal = await add({ companyId, title: "Proposal", bytes: Buffer.from(`%PDF-1.7\n% one ${stamp}\n`), fileName: "proposal.pdf", contentType: "application/pdf" });
    await docs.addDocumentVersion(db, admin, { documentId: proposal.id, text: "# Proposal\n\nVersion two, as text.\n", note: "After the call" });
    expect((await jobs(proposal.id)).map((j) => j.payload.versionId)).toHaveLength(2);
    const secret = await add({ companyId, title: "Pricing floor", text: "Floor.", confidential: true });
    const flagged = await add({ companyId, title: "Handover", text: "Handover\npassword: Tr0ub4dor&3xq\n" });
    expect(await jobs(secret.id)).toHaveLength(0);
    expect(await jobs(flagged.id)).toHaveLength(0);
  });

  it("sends the shared filing, and Library fetches exactly the bytes it was told about", async () => {
    const proposal = made.at(1)!;
    for (const job of await jobs(proposal)) expect(await filing.fileDocumentVersion(job.payload, db, library)).toMatch(/^filed: /);
    // The outbox is read without an order, so the two jobs may come back either
    // way round (it failed main's crm verify); what this checks is
    // that each version is filed, so compare them by version.
    filed.sort((a, b) => a.filing.document.version - b.filing.document.version);
    expect(filed.map((f) => f.filing.document.version)).toEqual([1, 2]);
    expect(filed[0]!.filing).toMatchObject({
      source: "fennec",
      orgId: "org_example_test",
      document: { id: proposal, title: "Proposal", kind: "document", note: null },
      visibility: "org",
      client: { id: companyId, name: `Filing Client ${stamp}` },
      createdBy: { email: `avery.${stamp}@example.test`, name: `Avery Admin ${stamp}` },
    });
    expect(filed[0]!.filing.document.url).toMatch(new RegExp(`/companies/${companyId}#documents$`));
    expect(filed[1]!.filing.document.note).toBe("After the call");
    expect(Buffer.from(filed[0]!.bytes).toString()).toContain("% one");
    expect(Buffer.from(filed[1]!.bytes).toString()).toBe("# Proposal\n\nVersion two, as text.\n");
  });

  it("hands Library being down back to the outbox, and files nothing once documents live in Library", async () => {
    const r = await add({ companyId, title: "Late", text: "Late." });
    const [job] = await jobs(r.id);
    down = true;
    await expect(filing.fileDocumentVersion(job!.payload, db, library)).rejects.toThrow("Vulpes has not taken it yet");
    down = false;
    await set("client_documents_in", "library");
    expect(await filing.fileDocumentVersion(job!.payload, db, library)).toBe("skipped: filing is off");
  });
});
