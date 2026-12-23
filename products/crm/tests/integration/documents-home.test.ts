import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

process.env.LIBRARY_FENNEC_SECRET = "library-fennec-home-integration-secret-000000";
process.env.LIBRARY_ORIGIN = "https://library.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "fallow.test";
process.env.APP_ORIGIN = "https://crm.test.invalid";

describe("client documents with Library connected", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let s: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  const company = newId("cmp");
  const manager = newId("usr");
  const docs = { plain: newId("doc"), flagged: newId("doc"), retired: newId("doc"), secret: newId("doc"), moved: newId("doc") };
  const versionOf = (id: string) => `${id}_v1`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    s = await import("@/db/schema");
    orm = await import("drizzle-orm");
    await db.insert(s.users).values({ id: manager, email: `ines-${manager.toLowerCase()}@fallow.test`, name: "Ines", role: "admin" });
    await db.insert(s.companies).values({ id: company, name: `Fallow ${company}`, normalizedName: `fallow ${company.toLowerCase()}` });
    const doc = (id: string, over: Record<string, unknown> = {}) => ({ id, companyId: company, kind: "proposal", title: `Paper ${id}`, audience: "client" as const, status: "approved" as const, versionCount: 1, ...over });
    await db.insert(s.documents).values([
      doc(docs.plain),
      doc(docs.flagged),
      doc(docs.retired, { status: "retired" }),
      doc(docs.secret, { confidential: true }),
      doc(docs.moved, { libraryPageId: "pg_moved", libraryPageUrl: "https://library.test.invalid/p/pg_moved", libraryMovedAt: new Date() }),
    ]);
    await db.insert(s.documentVersions).values(
      Object.values(docs).map((id) => ({
        id: versionOf(id),
        documentId: id,
        version: 1,
        contentType: "text/plain",
        sizeBytes: 5,
        sha256: "a".repeat(64),
        extraction: "text" as never,
        text: "hello",
        credentialFindings: id === docs.flagged ? ([{ kind: "token", line: 1 }] as never) : null,
      })),
    );
    await db.delete(s.appSettings).where(orm.inArray(s.appSettings.key, ["client_documents_in", "client_spaces_for"]));
    // What an older build stored for a workspace that chose to keep its documents here.
    await db.insert(s.appSettings).values([{ key: "client_documents_in", value: "fennec" }, { key: "client_spaces_for", value: "every_company" }]);
  });
  afterAll(async () => {
    await db.delete(s.appSettings).where(orm.inArray(s.appSettings.key, ["client_documents_in", "client_spaces_for"]));
    await db.delete(s.jobOutbox).where(orm.inArray(s.jobOutbox.kind, ["library.company_event", "library.document_move"]));
    await sql.end({ timeout: 5 });
  });

  it("reads Library as their home whatever an older build stored, and announces the clients once", async () => {
    const registry = await import("@/modules/settings/registry");
    const events = await import("@/modules/library/events");
    expect((await registry.clientDocumentSettings(db)).clientDocumentsIn).toBe("library");
    const announced = () => db.select().from(s.jobOutbox).where(orm.eq(s.jobOutbox.idempotencyKey, `library:company.created:${company}`));
    expect(await announced()).toHaveLength(0);
    expect(await events.settleDocumentsHome(db)).toBeGreaterThanOrEqual(1);
    expect(await announced()).toHaveLength(1);
    // The next start announces nothing.
    expect(await events.settleDocumentsHome(db)).toBe(0);
    expect(await announced()).toHaveLength(1);
  });

  it("moves only what may leave: a credential or a retired document stays, and nothing is queued twice", async () => {
    const { moveDocumentsToLibrary } = await import("@/modules/library/move-documents");
    const queuedFor = async () =>
      (await db.select({ id: orm.sql<string>`${s.jobOutbox.payload}->>'documentId'` }).from(s.jobOutbox).where(orm.sql`${s.jobOutbox.payload}->>'documentId' IN (${orm.sql.join(Object.values(docs).map((d) => orm.sql`${d}`), orm.sql`, `)})`)).map((r) => r.id).sort();
    await expect(moveDocumentsToLibrary(db, { userId: manager, role: "member" })).rejects.toThrow(/manager/);
    const first = await moveDocumentsToLibrary(db, { userId: manager, role: "admin" });
    expect(first.keptInFennec.credentialFound).toBeGreaterThanOrEqual(1);
    expect(first.keptInFennec.retired).toBeGreaterThanOrEqual(1);
    expect(await queuedFor()).toEqual([docs.plain, docs.secret].sort());
    await moveDocumentsToLibrary(db, { userId: manager, role: "admin" });
    expect(await queuedFor()).toEqual([docs.plain, docs.secret].sort());
  });

  it("shows a room's visitor only a client version still kept here", async () => {
    const { decideDocumentView } = await import("@/modules/library/document-delivery");
    const ask = async (id: string) =>
      (await decideDocumentView(db, { item: { type: "document-version", documentId: id, versionId: versionOf(id), sha256: "a".repeat(64) } } as never)) as { allow?: boolean; deny?: boolean };
    expect(await ask(docs.plain)).toMatchObject({ allow: true });
    expect(await ask(docs.moved)).toMatchObject({ deny: true });
    expect(await ask(docs.secret)).toMatchObject({ deny: true });
    expect(await ask(docs.flagged)).toMatchObject({ deny: true });
    expect(await ask(docs.retired)).toMatchObject({ deny: true });
  });
});
