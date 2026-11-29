import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { fetchFile } from "@codefox/shared/contracts/files.ts";
import { claimedFilingSource, libraryFilingSchema, verifyLibraryFiling, type LibraryFiling } from "@codefox/shared/contracts/library-filing.ts";
import { GET } from "@/app/api/files/[objectId]/route";
import { db } from "@/lib/db/client";
import { artifactRevisions, documents, jobOutbox, recipients, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { updateInstanceSettings } from "@/lib/settings";
import { putObject } from "@/lib/storage";
import { enqueueJob } from "@/lib/jobs/service";
import { enqueueLibraryFiling, fileSignedDocument, LIBRARY_SETUP_MAX_WAITS, libraryMayHave, runLibraryFilingJob } from "./filing";
import { TIMESTAMP_RECHECK_MS } from "@/lib/seal/final";

/**
 * Corsac's half of filing a signed document in Vulpes Library, end to end against the real database, the real
 * object store and the real `/api/files` route: the job builds the shared filing, signs it with the door's pair
 * secret, and a stand-in Library (verifying exactly as Library's `/api/suite/documents` does) fetches the sealed
 * PDF back through Corsac's file route and checks it by hash. Library's own half is
 * `products/library/lib/integrations/suite/filing.int.test.ts`.
 */

const SECRET = vi.hoisted(() => {
  const secret = "library-corsac-pair-secret-for-the-filing-test-01";
  process.env.LIBRARY_CORSAC_SECRET = secret;
  process.env.LIBRARY_ORIGIN = "https://library.filing.test";
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  return secret;
});

const PDF = Buffer.from("%PDF-1.7 sealed for filing\n");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

let documentId: string;
let artifactId: string;

/** Revision 2, as the trusted timestamp appends it: other bytes, and the copy Corsac's verify calls current. */
const STAMPED = Buffer.from("%PDF-1.7 sealed for filing\n% with a DocTimeStamp\n");
async function stamp() {
  const id = newId("art");
  const fileKey = `artifacts/${documentId}/r2-${id}.pdf`;
  await putObject(fileKey, STAMPED);
  await db.insert(artifactRevisions).values({ id, documentId, revision: 2, kind: "timestamped", sha256: sha(STAMPED), fileKey });
  return id;
}

async function seed(over: Partial<typeof documents.$inferInsert> = {}) {
  documentId = newId("doc");
  artifactId = newId("art");
  const fileKey = `artifacts/${documentId}/r1-${artifactId}.pdf`;
  await putObject(fileKey, PDF);
  await db.insert(documents).values({ id: documentId, kind: "document", title: "SOW - Meridian", completedAt: new Date(), visibility: "org", ...over });
  await db.insert(artifactRevisions).values({ id: artifactId, documentId, revision: 1, kind: "sealed", sha256: sha(PDF), fileKey });
  await db.insert(recipients).values({ id: newId("rcp"), documentId, name: "Ada CFO", email: "ada@meridian.test", role: "signer", orderIndex: 1 });
  return { artifactId, sha256: sha(PDF), bytes: PDF.length };
}

/** Library's door, as its route checks it, then its fetch of the file through Corsac's real route. */
function fakeLibrary(opts: { down?: boolean } = {}) {
  const filed: LibraryFiling[] = [];
  const fetched: Uint8Array[] = [];
  const corsac = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(String(input), init);
    const objectId = decodeURIComponent(new URL(request.url).pathname.split("/").at(-1)!);
    return GET(request, { params: Promise.resolve({ objectId }) });
  }) as typeof fetch;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (opts.down) throw new TypeError("fetch failed");
    expect(String(input)).toBe("https://library.filing.test/api/suite/documents");
    const headers = new Headers(init!.headers);
    const raw = String(init!.body);
    expect(claimedFilingSource(headers)).toBe("corsac");
    expect(verifyLibraryFiling({ rawBody: raw, headers, secret: SECRET })).toEqual({ ok: true });
    const filing = libraryFilingSchema.parse(JSON.parse(raw));
    const got = await fetchFile({ ref: filing.file, app: "library", secret: SECRET, origin: new URL(filing.file.href).origin, fetchImpl: corsac });
    if (!got.ok) return Response.json({ status: "refused", code: got.code === "not_exportable" ? "not_exportable" : "not_found", message: "no" });
    filed.push(filing);
    fetched.push(got.bytes);
    return Response.json({ status: "filed", pageId: "pge_1", url: "https://library.filing.test/p/pge_1", version: filing.document.version });
  }) as typeof fetch;
  return { impl, filed, fetched };
}

beforeEach(async () => {
  await updateInstanceSettings(db, { libraryFiling: ["signed"], libraryFilingFrom: "all" });
});

afterEach(async () => {
  await updateInstanceSettings(db, { libraryFiling: [] });
  await db.delete(jobOutbox).where(sql`${jobOutbox.payload}->>'documentId' = ${documentId}`);
  await db.delete(artifactRevisions).where(eq(artifactRevisions.documentId, documentId));
  await db.delete(documents).where(eq(documents.id, documentId));
});

describe("filing a signed document in Library", () => {
  it("sends the shared filing, and Library fetches the very PDF that was sealed", async () => {
    const artifact = await seed();
    const library = fakeLibrary();
    const result = await fileSignedDocument(db, { documentId, ...artifact }, library.impl);
    expect(result).toEqual({ status: "filed", pageId: "pge_1", url: "https://library.filing.test/p/pge_1", version: 1 });
    // Library's page id is kept on the document, so its page can open the filed copy.
    const [kept] = await db.select({ libraryPageId: documents.libraryPageId }).from(documents).where(eq(documents.id, documentId));
    expect(kept?.libraryPageId).toBe("pge_1");
    expect(library.filed[0]).toMatchObject({
      source: "corsac",
      orgId: "org_codefox_ai",
      document: { id: documentId, version: 1, title: "SOW - Meridian", kind: "signed" },
      visibility: "org",
      client: null,
      file: { app: "corsac", objectId: artifactId, sha256: sha(PDF), bytes: PDF.length },
      people: [{ email: "ada@meridian.test", name: "Ada CFO" }],
    });
    expect(Buffer.from(library.fetched[0]!)).toEqual(PDF);
  });

  it("files nothing private, practice or unfinished, and asks Library nothing", async () => {
    for (const over of [{ visibility: "private" }, { testMode: true }, { completedAt: null }] as const) {
      const artifact = await seed(over);
      const library = fakeLibrary();
      expect(await fileSignedDocument(db, { documentId, ...artifact }, library.impl)).toEqual({ status: "skipped" });
      expect(library.filed).toEqual([]);
      await db.delete(artifactRevisions).where(eq(artifactRevisions.documentId, documentId));
      await db.delete(documents).where(eq(documents.id, documentId));
    }
  });

  it("is off by default: with nothing chosen, nothing is queued and nothing is sent", async () => {
    await updateInstanceSettings(db, { libraryFiling: [] });
    const artifact = await seed();
    await enqueueLibraryFiling(db, documentId, artifact);
    expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${documentId}`))).toHaveLength(0);
    const library = fakeLibrary();
    expect(await fileSignedDocument(db, { documentId, ...artifact }, library.impl)).toEqual({ status: "skipped" });
  });

  it("set to the documents made for a room or a deal, files what an agent's key made and leaves a person's alone", async () => {
    await updateInstanceSettings(db, { libraryFilingFrom: "products" });
    try {
      const [person, agent] = await db
        .insert(users)
        .values([
          { id: newId("usr"), email: `${newId("usr")}@codefox.ai`, name: "A person", role: "member" },
          { id: newId("usr"), email: `${newId("usr")}@agents.invalid`, name: "A product's agent", role: "member", kind: "agent" },
        ])
        .returning();
      // A person's document, and one nobody owns: not queued, not sent, and the file door refuses Library the PDF.
      for (const ownerId of [person!.id, null]) {
        const artifact = await seed({ ownerId });
        await enqueueLibraryFiling(db, documentId, artifact);
        expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${documentId}`))).toHaveLength(0);
        const library = fakeLibrary();
        expect(await fileSignedDocument(db, { documentId, ...artifact }, library.impl)).toEqual({ status: "skipped" });
        expect(library.filed).toEqual([]);
        expect(await libraryMayHave(db, artifactId)).toEqual({ ok: false, code: "not_exportable" });
        await db.delete(artifactRevisions).where(eq(artifactRevisions.documentId, documentId));
        await db.delete(documents).where(eq(documents.id, documentId));
      }
      // The one an agent's key made (a room's from Vulpes, a deal's from Fennec): filed as ever.
      const artifact = await seed({ ownerId: agent!.id });
      await enqueueLibraryFiling(db, documentId, artifact);
      expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${documentId}`))).toHaveLength(1);
      const library = fakeLibrary();
      expect(await fileSignedDocument(db, { documentId, ...artifact }, library.impl)).toMatchObject({ status: "filed" });
      expect(library.filed).toHaveLength(1);
      // Still never a private one, whoever made it.
      await db.update(documents).set({ visibility: "private" }).where(eq(documents.id, documentId));
      expect(await fileSignedDocument(db, { documentId, ...artifact }, fakeLibrary().impl)).toEqual({ status: "skipped" });
    } finally {
      await updateInstanceSettings(db, { libraryFilingFrom: "all" });
    }
  });

  it("queues one job per document, however often the seal is re-entered", async () => {
    const artifact = await seed();
    await enqueueLibraryFiling(db, documentId, artifact);
    await enqueueLibraryFiling(db, documentId, artifact);
    const jobs = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${documentId}`));
    expect(jobs.map((j) => [j.kind, j.payload])).toEqual([["library.file", { documentId, ...artifact }]]);
  });

  it("hands Library being down back to the outbox as a retry, never a throw from the seal", async () => {
    const artifact = await seed();
    expect(await fileSignedDocument(db, { documentId, ...artifact }, fakeLibrary({ down: true }).impl)).toEqual({ status: "retry", reason: "TypeError" });
  });

  it("waits an hour, without spending an attempt, while Library has no organisation yet, and gives up after a week", async () => {
    const artifact = await seed();
    const notSetUp = (async () => Response.json({ error: "unknown_org" }, { status: 403 })) as typeof fetch;
    const before = Date.now();
    await runLibraryFilingJob({ documentId, ...artifact }, notSetUp);
    const [wait] = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${documentId}:setup-wait:1`));
    expect(wait?.payload).toEqual({ documentId, ...artifact, setupWaits: 1 });
    expect(wait!.runAt.getTime()).toBeGreaterThanOrEqual(before + 59 * 60_000);
    await expect(runLibraryFilingJob({ documentId, ...artifact, setupWaits: LIBRARY_SETUP_MAX_WAITS }, notSetUp)).rejects.toThrow(/unknown_org/);
    await expect(runLibraryFilingJob({ documentId, ...artifact }, fakeLibrary({ down: true }).impl)).rejects.toThrow(/TypeError/);
  });
  it("files the timestamped revision once there is one, and Library fetches exactly those bytes", async () => {
    const artifact = await seed();
    const stampedId = await stamp();
    const library = fakeLibrary();
    expect(await fileSignedDocument(db, { documentId, ...artifact }, library.impl)).toMatchObject({ status: "filed" });
    expect(library.filed[0]!.file).toMatchObject({ objectId: stampedId, sha256: sha(STAMPED), bytes: STAMPED.length });
    expect(Buffer.from(library.fetched[0]!)).toEqual(STAMPED);
  });

  it("checks back in two minutes, without asking Library, while the trusted timestamp is still coming", async () => {
    const artifact = await seed();
    await enqueueJob(db, "seal.timestamp", { documentId }, { idempotencyKey: `seal.ts:${documentId}` });
    const never = (async () => { throw new Error("Library was asked before the timestamp"); }) as unknown as typeof fetch;
    const before = Date.now();
    await runLibraryFilingJob({ documentId, ...artifact }, never);
    const rechecks = await db.select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.file"), sql`${jobOutbox.payload}->>'documentId' = ${documentId}`));
    expect(rechecks.map((j) => j.payload)).toEqual([{ documentId, ...artifact }]);
    expect(rechecks[0]!.runAt.getTime()).toBeGreaterThanOrEqual(before + TIMESTAMP_RECHECK_MS - 1000);
    // The timestamp lands: the next check files revision 2.
    const stampedId = await stamp();
    await db.update(jobOutbox).set({ status: "done" }).where(eq(jobOutbox.idempotencyKey, `seal.ts:${documentId}`));
    const library = fakeLibrary();
    await runLibraryFilingJob({ documentId, ...artifact }, library.impl);
    expect(library.filed.map((f) => f.file.objectId)).toEqual([stampedId]);
  });
});
