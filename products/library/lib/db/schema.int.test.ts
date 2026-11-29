import { createHash } from "node:crypto";
import { eq, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { getDb } from "./client";
import * as schema from "./schema";
import { audit, blobRefs, blobs, fileTexts, pages, spaceMembers, spaces, users, versions } from "./schema";
import { newId } from "@/lib/ids";
import { dbRefusal } from "@/lib/test/db-error";
import { seedDocPage } from "@/lib/test/factories";
import { seedKind } from "@/lib/test/space-types";

// The rules the migrations make database facts, proved against the database: what a careless write
// is refused, not what the app happens not to do.

const tables = Object.values(schema as Record<string, unknown>).filter((v): v is PgTable => is(v, PgTable));

async function addVersion(s: { organisationId: string; pageId: string; userId: string }, number: number, body: { markdown?: string; blobHash?: string }) {
  const id = newId("ver");
  await getDb().insert(versions).values({ id, organisationId: s.organisationId, pageId: s.pageId, number, authorIds: [s.userId], channel: "editor", ...body });
  return id;
}

describe("schema 0001", () => {
  it("every drizzle table mirrors its table's columns, and every table has a mirror", async () => {
    const rows = (await getDb().execute(sql`
      SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name <> 'schema_migrations'`)) as unknown as Array<{ table_name: string; column_name: string }>;
    const inDb = new Map<string, string[]>();
    for (const r of rows) inDb.set(r.table_name, [...(inDb.get(r.table_name) ?? []), r.column_name]);
    // Hybrid search's vectors exist only where pgvector does (0052's library_vector_search_schema), and are read in
    // SQL, so they have no drizzle table: lib/search/embed.int.test.ts holds their shape.
    inDb.delete("page_chunks");

    const mirrored = new Map(tables.map((t) => [getTableConfig(t).name, getTableConfig(t).columns.map((c) => c.name).sort()]));
    expect([...mirrored.keys()].sort()).toEqual([...inDb.keys()].sort());
    for (const [name, columns] of mirrored) expect(columns, name).toEqual(inDb.get(name)!.sort());
  });

  it("refuses a row that points across organisations", async () => {
    const a = await seedDocPage();
    const b = await seedDocPage();
    await expect(
      getDb().insert(pages).values({ id: newId("pge"), organisationId: a.organisationId, spaceId: b.spaceId, sortKey: "a0", kind: "doc", title: "Stray" }),
    ).rejects.toSatisfy(dbRefusal(/foreign key/i));
    await expect(addVersion({ ...b, pageId: a.pageId }, 1, { markdown: "x" })).rejects.toSatisfy(dbRefusal(/foreign key/i));
  });

  it("keeps a page's parent in its own space", async () => {
    const s = await seedDocPage();
    const otherSpace = newId("spc");
    await getDb().insert(spaces).values({ id: otherSpace, organisationId: s.organisationId, ...(await seedKind(s.organisationId, "company")), slug: "company", name: "Company", visibility: "org", createdChannel: "editor" });
    await expect(
      getDb().insert(pages).values({ id: newId("pge"), organisationId: s.organisationId, spaceId: otherSpace, parentId: s.pageId, sortKey: "a0", kind: "doc", title: "Child" }),
    ).rejects.toSatisfy(dbRefusal(/foreign key/i));
  });

  it("holds an agent to member level with no password", async () => {
    const s = await seedDocPage();
    const agent = (role: "admin" | "member", passwordHash: string | null) =>
      getDb().insert(users).values({ id: newId("usr"), organisationId: s.organisationId, kind: "agent", email: `${newId("usr").toLowerCase()}@agents.test`, name: "Agent", role, passwordHash });
    await expect(agent("admin", null)).rejects.toSatisfy(dbRefusal(/users_agent_is_member/));
    await expect(agent("member", "hash")).rejects.toSatisfy(dbRefusal(/users_agent_is_member/));
    await agent("member", null);
  });

  it("never edits or deletes a version, except its name and flag, outside a purge", async () => {
    const s = await seedDocPage();
    const id = await addVersion(s, 1, { markdown: "The first text." });

    await getDb().update(versions).set({ name: "Sent to Apex", credentialFlagged: true }).where(eq(versions.id, id));
    await expect(getDb().update(versions).set({ markdown: "Rewritten." }).where(eq(versions.id, id))).rejects.toSatisfy(dbRefusal(/only in a purge/));
    await expect(getDb().update(versions).set({ note: "later" }).where(eq(versions.id, id))).rejects.toSatisfy(dbRefusal(/immutable/));
    await expect(getDb().delete(versions).where(eq(versions.id, id))).rejects.toSatisfy(dbRefusal(/never deleted/));

    const [after] = await getDb().select().from(versions).where(eq(versions.id, id));
    expect(after).toMatchObject({ markdown: "The first text.", name: "Sent to Apex", credentialFlagged: true });
  });

  it("lets a purge rewrite a version's content, and nothing else", async () => {
    const s = await seedDocPage();
    const id = await addVersion(s, 1, { markdown: "key=sk_live_123" });
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.update(versions).set({ markdown: "key=[redacted]" }).where(eq(versions.id, id));
    });
    const [after] = await getDb().select().from(versions).where(eq(versions.id, id));
    expect(after!.markdown).toBe("key=[redacted]");

    // Even a purge rewrites content only: who wrote it, and when, stay.
    await expect(
      getDb().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL library.purge = 'on'`);
        await tx.update(versions).set({ authorIds: ["usr_someone"] }).where(eq(versions.id, id));
      }),
    ).rejects.toSatisfy(dbRefusal(/immutable/));
  });

  it("marks a blob unreferenced until a reference arrives, and again when the last one goes", async () => {
    const s = await seedDocPage();
    const hash = createHash("sha256").update(newId("ver")).digest("hex");
    await getDb().insert(blobs).values({ hash, size: 3, contentType: "application/pdf" });
    const mark = async () => (await getDb().select().from(blobs).where(eq(blobs.hash, hash)))[0]!.unreferencedSince;
    expect(await mark()).not.toBeNull();

    const versionId = await addVersion(s, 1, { blobHash: hash });
    await getDb().insert(blobRefs).values({ hash, organisationId: s.organisationId, versionId });
    expect(await mark()).toBeNull();

    await getDb().delete(blobRefs).where(eq(blobRefs.versionId, versionId));
    expect(await mark()).not.toBeNull();
  });

  it("keeps the audit trail append-only", async () => {
    const s = await seedDocPage();
    const id = newId("aud");
    await getDb().insert(audit).values({ id, organisationId: s.organisationId, actorId: s.userId, action: "purge", subjectKind: "version", subjectId: "ver_x", reason: "a leaked key" });
    await expect(getDb().update(audit).set({ reason: "nothing" }).where(eq(audit.id, id))).rejects.toSatisfy(dbRefusal(/append-only/));
    await expect(getDb().delete(audit).where(eq(audit.id, id))).rejects.toSatisfy(dbRefusal(/append-only/));
  });
});

describe("schema 0002: agents that make spaces", () => {
  it("lets an agent name its accountable person, and a person name none", async () => {
    const s = await seedDocPage();
    const user = (kind: "person" | "agent", ownerUserId: string | null) =>
      getDb().insert(users).values({ id: newId("usr"), organisationId: s.organisationId, kind, email: `${newId("usr").toLowerCase()}@x.test`, name: "Someone", ownerUserId });
    await user("agent", s.userId);
    await user("agent", null);
    await expect(user("person", s.userId)).rejects.toSatisfy(dbRefusal(/users_owner_only_for_agents/));
  });

  it("lets an agent make a space through MCP and manage it, and an MCP space always has a maker", async () => {
    const s = await seedDocPage();
    const agentId = newId("usr");
    await getDb().insert(users).values({ id: agentId, organisationId: s.organisationId, kind: "agent", email: `${agentId.toLowerCase()}@agents.test`, name: "Decks agent", ownerUserId: s.userId });
    const spaceId = newId("spc");
    const space = { organisationId: s.organisationId, ...(await seedKind(s.organisationId, "team")), name: "Apex decks", visibility: "org" as const };
    await getDb().insert(spaces).values({ ...space, id: spaceId, slug: "apex-decks", createdBy: agentId, createdChannel: "mcp", aiWritesDirectly: true });
    await getDb().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId, userId: agentId, spaceRight: "manage" });
    const [made] = await getDb().select().from(spaces).where(eq(spaces.id, spaceId));
    expect(made).toMatchObject({ createdBy: agentId, createdChannel: "mcp", aiWritesDirectly: true });
    const [seeded] = await getDb().select().from(spaces).where(eq(spaces.id, s.spaceId));
    expect(seeded!.aiWritesDirectly).toBe(false);

    await expect(getDb().insert(spaces).values({ ...space, id: newId("spc"), slug: "orphan", createdChannel: "mcp" })).rejects.toSatisfy(dbRefusal(/spaces_mcp_has_creator/));
    // No default door: an insert that does not say which is refused.
    await expect(
      getDb().execute(sql`INSERT INTO spaces (id, organisation_id, kind, type_id, slug, name, visibility) VALUES (${newId("spc")}, ${s.organisationId}, 'shared', ${space.typeId}, 'silent', 'Silent', 'org')`),
    ).rejects.toSatisfy(dbRefusal(/created_channel/));
  });
});

describe("schema 0005: files", () => {
  const blob = async () => {
    const hash = createHash("sha256").update(newId("ver")).digest("hex");
    await getDb().insert(blobs).values({ hash, size: 3, contentType: "application/pdf" });
    return hash;
  };

  it("holds a file version's name with its content: it changes only in a purge, and a purge leaves neither hash nor name", async () => {
    const s = await seedDocPage();
    const hash = await blob();
    const id = newId("ver");
    await getDb().insert(versions).values({ id, organisationId: s.organisationId, pageId: s.pageId, number: 1, authorIds: [s.userId], channel: "editor", blobHash: hash, fileName: "a.pdf" });
    await expect(getDb().update(versions).set({ fileName: "b.pdf" }).where(eq(versions.id, id))).rejects.toSatisfy(dbRefusal(/only in a purge/));
    await expect(
      getDb().transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL library.purge = 'on'`);
        await tx.update(versions).set({ blobHash: null, purgedAt: new Date() }).where(eq(versions.id, id));
      }),
    ).rejects.toSatisfy(dbRefusal(/versions_text_or_blob|versions_file_name_is_a_file/));
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.update(versions).set({ blobHash: null, fileName: null, purgedAt: new Date() }).where(eq(versions.id, id));
    });
    // A version with neither text nor file is only ever a purged one; a doc's version has no file name.
    const bare = { organisationId: s.organisationId, pageId: s.pageId, authorIds: [s.userId], channel: "editor" as const };
    await expect(getDb().insert(versions).values({ ...bare, id: newId("ver"), number: 2 })).rejects.toSatisfy(dbRefusal(/versions_text_or_blob/));
    await expect(getDb().insert(versions).values({ ...bare, id: newId("ver"), number: 2, markdown: "x", fileName: "x.md" })).rejects.toSatisfy(dbRefusal(/versions_file_name_is_a_file/));
  });

  it("gives every reference exactly one referrer, and counts a page's own reference as a use", async () => {
    const s = await seedDocPage();
    const hash = await blob();
    const versionId = newId("ver");
    await getDb().insert(versions).values({ id: versionId, organisationId: s.organisationId, pageId: s.pageId, number: 1, authorIds: [s.userId], channel: "editor", markdown: "" });
    await expect(getDb().insert(blobRefs).values({ hash, organisationId: s.organisationId })).rejects.toSatisfy(dbRefusal(/blob_refs_one_referrer/));
    await expect(getDb().insert(blobRefs).values({ hash, organisationId: s.organisationId, versionId, pageId: s.pageId })).rejects.toSatisfy(dbRefusal(/blob_refs_one_referrer/));
    await getDb().insert(blobRefs).values({ hash, organisationId: s.organisationId, pageId: s.pageId });
    await expect(getDb().insert(blobRefs).values({ hash, organisationId: s.organisationId, pageId: s.pageId })).rejects.toSatisfy(dbRefusal(/duplicate key/));
    const mark = async () => (await getDb().select().from(blobs).where(eq(blobs.hash, hash)))[0]!.unreferencedSince;
    expect(await mark()).toBeNull();
    await getDb().delete(blobRefs).where(eq(blobRefs.pageId, s.pageId));
    expect(await mark()).not.toBeNull();
  });

  it("says why a file was not scanned, and keeps text only for one that was", async () => {
    const s = await seedDocPage();
    const versionId = newId("ver");
    await getDb().insert(versions).values({ id: versionId, organisationId: s.organisationId, pageId: s.pageId, number: 1, authorIds: [s.userId], channel: "editor", blobHash: await blob() });
    const row = { organisationId: s.organisationId, versionId };
    await expect(getDb().insert(fileTexts).values({ ...row, status: "not-scanned" })).rejects.toSatisfy(dbRefusal(/file_texts_reason_iff_not_scanned/));
    await expect(getDb().insert(fileTexts).values({ ...row, status: "not-scanned", reason: "too-large", text: "" })).rejects.toSatisfy(dbRefusal(/file_texts_text_iff_scanned/));
    await expect(getDb().insert(fileTexts).values({ ...row, status: "scanned", reason: null, text: null })).rejects.toSatisfy(dbRefusal(/file_texts_text_iff_scanned/));
    await getDb().insert(fileTexts).values({ ...row, status: "not-scanned", reason: "no-text-layer" });
  });
});
