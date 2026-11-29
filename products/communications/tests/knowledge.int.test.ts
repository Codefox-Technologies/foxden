import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxes, inboxGrants } from "@/lib/db/schema";
import { importKnowledge, listKnowledge, getKnowledgeSource, getKnowledgeVersion, getKnowledgeVersionOriginal, publishKnowledge, withdrawKnowledge } from "@/lib/knowledge/service";
import { retrieveKnowledge, retrieveKnowledgeForAgent, searchKnowledgePassages } from "@/lib/knowledge/retrieval";
import { afterTransactionStatement } from "./helpers/transactions";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL, deactivateTestUser } from "./helpers/database";
const inboxId = "00000000-0000-4000-8000-000000000001";
const bytes = new TextEncoder().encode("The desk opens at 09:00 on weekdays.");
const upload = { inboxId, title: "Opening hours", audience: "external" as const, filename: "hours.txt", mediaType: "text/plain", bytes };
const period = { effectiveFrom: new Date(Date.now() - 1000).toISOString(), effectiveUntil: null, supersedesVersionId: null };
describe("knowledge domain", () => {
  let db: Database, close: () => Promise<void>, admin: StaffUser, member: StaffUser, other: StaffUser;
  beforeAll(async () => { await prepareTestDatabase(); ({ db, close } = createDatabase(TEST_DATABASE_URL)); });
  beforeEach(async () => {
    await resetTestDatabase();
    admin = await provisionUser(db, { email: "admin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    member = await provisionUser(db, { email: "member@example.test", name: "Member", password: "long-password-one", role: "member" });
    other = await provisionUser(db, { email: "other@example.test", name: "Other", password: "long-password-one", role: "member" });
    await db.insert(inboxGrants).values({ inboxId, userId: member.id });
  });
  afterAll(async () => close?.());
  const retrieve = (audience: "external" | "internal" = "external", query = "desk opens") => retrieveKnowledge(db, member, { inboxId, query, audience });
  it("rechecks live authorization after the inbox lock and rolls back incomplete imports", async () => {
    let locked = false;
    const losingAdmin = afterTransactionStatement(db, async (statement) => {
      if (!locked && statement.includes("from inboxes") && statement.includes("for update")) {
        locked = true;
        await deactivateTestUser(db, admin.id);
      }
    });
    await expect(importKnowledge(losingAdmin, admin, upload)).rejects.toMatchObject({ status: 404 });
    expect(locked).toBe(true);
    expect(await db.execute(sql`select id from knowledge_sources`)).toHaveLength(0);
    admin = await provisionUser(db, { email: "secondadmin@example.test", name: "Admin", password: "long-password-one", role: "admin" });
    const failing = afterTransactionStatement(db, async (statement, tx) => {
      if (!statement.includes("insert into knowledge_events")) return;
      expect(await tx.execute(sql`select id from knowledge_versions`)).toHaveLength(1);
      expect(await tx.execute(sql`select id from knowledge_chunks`)).toHaveLength(1);
      throw new Error("Injected audit failure");
    });
    await expect(importKnowledge(failing, admin, upload)).rejects.toThrow("Injected audit failure");
    expect(await db.execute(sql`select id from knowledge_sources`)).toHaveLength(0);
    expect(await db.execute(sql`select id from knowledge_versions`)).toHaveLength(0);
    expect(await db.execute(sql`select id from knowledge_chunks`)).toHaveLength(0);
  });
  it("validates periods and revisions and leaves an explicit future supersession gap", async () => {
    await expect(importKnowledge(db, admin, { ...upload, title: "x".repeat(201) })).rejects.toMatchObject({ status: 400 });
    let source = await importKnowledge(db, admin, upload);
    const first = source.versions[0].id;
    for (const dates of [ { effectiveFrom: "", effectiveUntil: null }, { effectiveFrom: "2001-01-01", effectiveUntil: "2000-01-01" }, { effectiveFrom: "2000-01-01", effectiveUntil: "invalid" } ]) {
      await expect(publishKnowledge(db, admin, { versionId: first, expectedRevision: source.revision, ...period, ...dates })).rejects.toMatchObject({ status: 400 });
    }
    source = await publishKnowledge(db, admin, { versionId: first, expectedRevision: source.revision, ...period });
    await expect(importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision - 1 })).rejects.toMatchObject({ code: "knowledge_changed" });
    source = await importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision });
    const second = source.versions[0].id;
    await expect(db.execute(sql`update knowledge_versions set original = decode('00', 'hex') where id = ${second}`)).rejects.toThrow();
    source = await publishKnowledge(db, admin, { versionId: second, expectedRevision: source.revision, ...period, effectiveFrom: "2099-01-01T00:00:00Z", supersedesVersionId: first });
    expect((await retrieve()).evidence).toEqual([]);
    await expect(withdrawKnowledge(db, admin, { versionId: first, expectedRevision: source.revision })).rejects.toMatchObject({ status: 409 });
    const events = await db.execute(sql`select state, actor_user_id, effective_from, effective_until from knowledge_events where source_id = ${source.id}`);
    expect(events.map((e) => e.state)).toEqual(["draft", "published", "draft", "superseded", "published"]);
    expect(events.every((e) => e.actor_user_id === admin.id)).toBe(true);
  });
  it("publishes and withdraws atomically, keeps originals and historical attribution", async () => {
    let source = await importKnowledge(db, admin, upload);
    expect(source.revision).toBe(1);
    expect((await retrieve()).evidence).toEqual([]);
    const versionId = source.versions[0].id;
    const stored = await db.execute(sql`select original, sha256 from knowledge_versions where id = ${versionId}`);
    expect(Buffer.from(stored[0].original as Uint8Array)).toEqual(Buffer.from(bytes));
    expect(stored[0].sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(JSON.stringify(source)).not.toContain("original");
    source = await publishKnowledge(db, admin, { versionId, expectedRevision: source.revision, ...period });
    expect((await retrieve()).evidence[0]).toMatchObject({ versionId, audience: "external" });
    expect((await retrieve()).knowledgeRevision).toBe(1);
    await expect(db.execute(sql`update knowledge_versions set title = 'changed' where id = ${versionId}`)).rejects.toThrow();
    await expect(db.execute(sql`update knowledge_chunks set text = 'changed' where version_id = ${versionId}`)).rejects.toThrow();
    source = await withdrawKnowledge(db, admin, { versionId, expectedRevision: source.revision });
    expect((await retrieve()).evidence).toEqual([]);
    expect((await retrieve()).knowledgeRevision).toBe(2);
    expect(await withdrawKnowledge(db, admin, { versionId, expectedRevision: source.revision })).toEqual(source);
    const page = await getKnowledgeVersion(db, member, { versionId });
    expect(page.chunks[0].text).toContain("desk");
    expect(page.history.map((e) => [e.state, e.actorName])).toEqual([["draft", admin.name], ["published", admin.name], ["withdrawn", admin.name]]);
    expect(page.history[1].effectiveFrom).toBe(period.effectiveFrom);
    await expect(publishKnowledge(db, admin, { versionId, expectedRevision: source.revision, ...period })).rejects.toMatchObject({ status: 409 });
  });
  it("serves a version's original bytes to the manager and granted members, and refuses others", async () => {
    const source = await importKnowledge(db, admin, upload);
    const versionId = source.versions[0].id;
    const asAdmin = await getKnowledgeVersionOriginal(db, admin, versionId);
    expect(Buffer.from(asAdmin.original)).toEqual(Buffer.from(bytes));
    expect(asAdmin.filename).toBe("hours.txt");
    expect(asAdmin.mediaType).toBe("text/plain");
    expect(Buffer.from((await getKnowledgeVersionOriginal(db, member, versionId)).original)).toEqual(Buffer.from(bytes));
    await expect(getKnowledgeVersionOriginal(db, other, versionId)).rejects.toMatchObject({ status: 404 });
  });

  it("enforces live admin and grants on every interface", async () => {
    await expect(importKnowledge(db, member, { ...upload, bytes: new Uint8Array() })).rejects.toMatchObject({ status: 403 });
    const source = await importKnowledge(db, admin, upload);
    const versionId = source.versions[0].id;
    await expect(publishKnowledge(db, member, { versionId, expectedRevision: source.revision, ...period })).rejects.toMatchObject({ status: 403 });
    await expect(withdrawKnowledge(db, member, { versionId, expectedRevision: source.revision })).rejects.toMatchObject({ status: 403 });
    expect((await listKnowledge(db, other, {})).items).toEqual([]);
    await expect(getKnowledgeSource(db, other, source.id)).rejects.toMatchObject({ status: 404 });
    await expect(getKnowledgeVersion(db, other, { versionId })).rejects.toMatchObject({ status: 404 });
    await expect(retrieveKnowledge(db, other, { inboxId, query: "desk", audience: "external" })).rejects.toMatchObject({ status: 404 });
    await deactivateTestUser(db, admin.id);
    await expect(importKnowledge(db, admin, upload)).rejects.toMatchObject({ status: 404 });
    await expect(publishKnowledge(db, admin, { versionId, expectedRevision: source.revision, ...period })).rejects.toMatchObject({ status: 404 });
    await deactivateTestUser(db, member.id);
    await expect(getKnowledgeSource(db, member, source.id)).rejects.toMatchObject({ status: 404 });
  });
  it("requires explicit supersession and rejects simultaneous stale publications", async () => {
    let source = await importKnowledge(db, admin, upload);
    const first = source.versions[0].id;
    source = await publishKnowledge(db, admin, { versionId: first, expectedRevision: source.revision, ...period });
    source = await importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision, title: "New hours" });
    const second = source.versions[0].id;
    await expect(publishKnowledge(db, admin, { versionId: second, expectedRevision: source.revision, ...period })).rejects.toMatchObject({ status: 409 });
    const request = { versionId: second, expectedRevision: source.revision, ...period, supersedesVersionId: first };
    const results = await Promise.allSettled([publishKnowledge(db, admin, request), publishKnowledge(db, admin, request)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "knowledge_changed", status: 409 });
    expect((await getKnowledgeSource(db, admin, source.id)).versions.map((v) => v.state)).toEqual(["published", "superseded"]);
    expect((await retrieve()).evidence.every((e) => e.versionId === second)).toBe(true);
  });
  it("filters period and audience before bounding ranked matches", async () => {
    for (const kind of ["internal", "future", "expired", "external"] as const) {
      const source = await importKnowledge(db, admin, { ...upload, audience: kind === "internal" ? "internal" : "external", bytes: new TextEncoder().encode("desk ".repeat(3000)) });
      await publishKnowledge(db, admin, { versionId: source.versions[0].id, expectedRevision: source.revision, ...period,
        effectiveFrom: kind === "future" ? "2099-01-01T00:00:00Z" : "2000-01-01T00:00:00Z",
        effectiveUntil: kind === "expired" ? "2001-01-01T00:00:00Z" : null });
    }
    const result = await retrieve();
    expect(result.evidence).toHaveLength(6);
    expect(new Set(result.evidence.map((e) => e.sourceId)).size).toBe(1);
    expect(result.evidence.reduce((sum, e) => sum + e.text.length, 0)).toBeLessThanOrEqual(7200);
    expect(result.evidence.every((e) => e.audience === "external")).toBe(true);
    expect((await retrieve("internal")).evidence.every((e) => e.audience === "internal")).toBe(true);
    expect((await retrieve("external", "nomatch | !:*" )).evidence).toEqual([]);
    expect((await retrieve("external", Array.from({ length: 20 }, (_, n) => `none${n}`).join(" ") + " desk")).evidence).toEqual([]);
    expect((await retrieve("external", " | !:*" )).evidence).toEqual([]);
    expect((await retrieve()).evidence).toEqual(result.evidence);
    await expect(retrieve("external", "x".repeat(201))).rejects.toMatchObject({ status: 400 });
  });
  it("searches passages across visible sources, drafts included, with live evidence first and inbox access enforced", async () => {
    const hostel = await importKnowledge(db, admin, { ...upload, title: "Hostel applications", bytes: new TextEncoder().encode("Hostel applications for semester two close on 30 June.") });
    await publishKnowledge(db, admin, { versionId: hostel.versions[0].id, expectedRevision: hostel.revision, ...period });
    const draft = await importKnowledge(db, admin, { ...upload, title: "Hostel draft", bytes: new TextEncoder().encode("Late hostel applications for semester two are reviewed weekly.") });
    const found = await searchKnowledgePassages(db, member, { query: "when do hostel applications close for semester two?" });
    expect(found.passages.map((p) => p.title)).toEqual(["Hostel applications", "Hostel draft"]);
    expect(found.passages[0]).toMatchObject({ live: true, state: "published", sourceId: hostel.id, inboxId, ordinal: 0, matched: 5 });
    expect(found.passages[1]).toMatchObject({ live: false, state: "draft", sourceId: draft.id, matched: 4 });
    expect(found.passages[0].snippet).toContain("\u0002close\u0003");
    const typo = await searchKnowledgePassages(db, member, { query: "hostle aplications semster two" });
    expect(typo.corrections).toEqual([{ from: "hostle", to: "hostel" }, { from: "aplications", to: "applications" }, { from: "semster", to: "semester" }]);
    expect(typo.passages.map((p) => p.title)).toEqual(["Hostel applications", "Hostel draft"]);
    expect((await searchKnowledgePassages(db, other, { query: "hostel" })).passages).toEqual([]);
    expect((await searchKnowledgePassages(db, other, { query: "hostle" })).corrections).toEqual([]);
    expect((await searchKnowledgePassages(db, member, { query: "is it on the?" })).passages).toEqual([]);
    expect((await searchKnowledgePassages(db, member, { query: " | !:*" })).passages).toEqual([]);
    await withdrawKnowledge(db, admin, { versionId: draft.versions[0].id, expectedRevision: draft.revision });
    expect((await searchKnowledgePassages(db, member, { query: "hostel weekly" })).passages.map((p) => p.title)).toEqual(["Hostel applications"]);
  });
  it("keeps the snapshot transaction committable after a statement rejected inside a savepoint, which search relies on", async () => {
    // Without the savepoint the driver would rethrow the rejected statement at commit.
    const snapshot = { isolationLevel: "repeatable read", accessMode: "read only" } as const;
    const result = await db.transaction(async (tx) => {
      const failure = await tx.transaction(async (inner) => inner.execute(sql`select to_tsquery('simple', 'a &')`)).catch((error: unknown) => error);
      const revision = await tx.execute(sql`select knowledge_revision from inboxes where id = ${inboxId}`);
      return { code: (failure as { cause?: { code?: string } }).cause?.code, revision: Number(revision[0].knowledge_revision) };
    }, snapshot);
    expect(result).toEqual({ code: "42601", revision: 0 });
  });
  it("retrieves for the agent only current external publications, with no actor", async () => {
    for (const audience of ["internal", "external"] as const) {
      const source = await importKnowledge(db, admin, { ...upload, audience });
      await publishKnowledge(db, admin, { versionId: source.versions[0].id, expectedRevision: source.revision, ...period });
    }
    const result = await retrieveKnowledgeForAgent(db, { inboxId, query: "desk opens" });
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0]).toMatchObject({ audience: "external", effectiveFrom: period.effectiveFrom, effectiveUntil: null });
    expect(result.knowledgeRevision).toBe(Number((await db.execute(sql`select knowledge_revision from inboxes where id = ${inboxId}`))[0].knowledge_revision));
    expect((await retrieveKnowledgeForAgent(db, { inboxId, query: " | !:*" })).evidence).toEqual([]);
    await expect(retrieveKnowledgeForAgent(db, { inboxId: randomUUID(), query: "desk" })).rejects.toMatchObject({ status: 404 });
  });
  it("lists latest draft and current publication metadata independently without document bodies", async () => {
    let source = await importKnowledge(db, admin, upload);
    const publishedId = source.versions[0].id;
    source = await publishKnowledge(db, admin, { versionId: publishedId, expectedRevision: source.revision, ...period });
    source = await importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision, title: "New draft", audience: "internal" });
    const page = await listKnowledge(db, member, {});
    expect(page.items[0].latestVersion).toEqual(source.versions[0]);
    expect(page.items[0].publishedVersion).toEqual(source.versions[1]);
    expect(page.items[0].latestVersion).toMatchObject({ state: "draft", audience: "internal" });
    expect(page.items[0].publishedVersion).toMatchObject({ id: publishedId, state: "published", audience: "external" });
    expect(JSON.stringify(page)).not.toMatch(/original|extracted|The desk opens/);
    await withdrawKnowledge(db, admin, { versionId: publishedId, expectedRevision: source.revision });
    const withdrawn = await listKnowledge(db, member, {});
    expect(withdrawn.items[0].publishedVersion).toBeNull();
    expect(withdrawn.items[0].latestVersion?.state).toBe("draft");
  });
  it("returns a current publication older than the first version page for explicit supersession", async () => {
    let source = await importKnowledge(db, admin, upload);
    const publishedId = source.versions[0].id;
    source = await publishKnowledge(db, admin, { versionId: publishedId, expectedRevision: source.revision, ...period });
    for (let n = 0; n < 21; n++) source = await importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision });
    const detail = await getKnowledgeSource(db, member, source.id);
    expect(detail.versions).toHaveLength(20);
    expect(detail.versions.some(version => version.id === publishedId)).toBe(false);
    expect(detail.publishedVersion).toMatchObject({ id: publishedId, number: 1, state: "published" });
    expect(JSON.stringify(detail)).not.toMatch(/original|extracted|The desk opens/);
    const published = await publishKnowledge(db, admin, { versionId: detail.versions[0].id, expectedRevision: detail.revision, ...period, supersedesVersionId: detail.publishedVersion!.id });
    expect(published.publishedVersion?.id).toBe(detail.versions[0].id);
    expect((await getKnowledgeVersion(db, member, { versionId: publishedId })).version.state).toBe("superseded");
  });
  it("bounds list, version metadata and chunk reads with duplicate-free keysets", async () => {
    let source = await importKnowledge(db, admin, { ...upload, bytes: new TextEncoder().encode("desk ".repeat(3000)) });
    const versionId = source.versions[0].id;
    for (let n = 0; n < 21; n++) source = await importKnowledge(db, admin, { ...upload, sourceId: source.id, expectedRevision: source.revision });
    expect(source.versions).toHaveLength(20);
    const older = await getKnowledgeSource(db, admin, source.id, source.nextVersionBefore!);
    expect(older.versions.map((v) => v.number)).toEqual([2, 1]);
    const first = await getKnowledgeVersion(db, member, { versionId });
    expect(first.chunks).toHaveLength(10);
    expect((await getKnowledgeVersion(db, member, { versionId, offset: first.nextOffset! })).chunks.length).toBeGreaterThan(0);
    for (let n = 0; n < 50; n++) await importKnowledge(db, admin, upload);
    const page = await listKnowledge(db, member, {});
    const next = await listKnowledge(db, member, { cursor: page.nextCursor! });
    expect(page.items).toHaveLength(50);
    expect(next.items).toHaveLength(1);
    expect(new Set([...page.items, ...next.items].map((s) => s.id)).size).toBe(51);
    const otherInbox = randomUUID();
    await db.insert(inboxes).values({ id: otherInbox, name: "Other", slug: "other" });
    await importKnowledge(db, admin, { ...upload, inboxId: otherInbox });
    expect((await listKnowledge(db, member, { inboxId: otherInbox })).items).toEqual([]);
  });
});
