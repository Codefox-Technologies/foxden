/**
 * Upload quotas per space (§15.4, §19; lib/files/quota.ts): the operator's default, an admin's quota for
 * one space, an upload past it refused with what the space uses and what its quota is (in the browser
 * and over MCP alike), and how content addressing is counted: once per space, whatever other spaces
 * hold the same bytes.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-quota-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

const { getDb } = await import("@/lib/db/client");
const { audit } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { seedOrg, seedPerson, seedSpace } = await import("@/lib/test/shell-factories");
const { setAiWritesDirectly } = await import("@/lib/spaces/write");
const { handleMcpMessage } = await import("@/lib/mcp/server");
const { libraryToolset } = await import("@/lib/mcp/tools");
const { refused } = await import("./http");
const { quotaBytes, setSpaceQuota, spaceQuota, spaceUsage } = await import("./quota");
const { uploadDocImage, uploadFilePage, uploadFileVersion } = await import("./upload");
type McpCtx = import("@/lib/mcp/auth").McpCtx;

const db = () => getDb();
const KB = 1024;
const bytes = (b: Buffer) => (async function* () { yield b; })();
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

let org: Awaited<ReturnType<typeof seedOrg>>;
let admin: Awaited<ReturnType<typeof seedPerson>>;
let member: Awaited<ReturnType<typeof seedPerson>>;
let a: { id: string; slug: string };
let b: { id: string; slug: string };
const six = randomBytes(600 * KB);

beforeAll(async () => {
  org = await seedOrg();
  admin = await seedPerson(org, { role: "admin" });
  member = await seedPerson(org);
  a = await seedSpace(org, { name: "Quota A", visibility: "org", members: [[admin.id, "manage"], [member.id, "edit"]] });
  b = await seedSpace(org, { name: "Quota B", visibility: "org", members: [[admin.id, "manage"], [member.id, "edit"]] });
  await setSpaceQuota(db(), admin, a.id, 1);
  await setSpaceQuota(db(), admin, b.id, 1);
});

const upload = (spaceId: string, body: Buffer, name = "file.bin") => uploadFilePage({ actor: { ...member, kind: "person" }, spaceId, fileName: name, body: bytes(body) });

describe("an upload quota per space", () => {
  it("is the operator's default unless a manager gives the space its own, and only a manager does", async () => {
    expect(quotaBytes({ uploadQuotaMb: null }, 10_240)).toBe(10_240 * 1024 * 1024);
    expect(quotaBytes({ uploadQuotaMb: null }, 0)).toBeNull();
    expect(quotaBytes({ uploadQuotaMb: 0 }, 10_240)).toBeNull();
    expect(quotaBytes({ uploadQuotaMb: 5 }, 10_240)).toBe(5 * 1024 * 1024);
    await expect(setSpaceQuota(db(), member, a.id, 100)).rejects.toThrow("Only a manager sets a space's upload quota.");
    expect(await spaceQuota(db(), a.id)).toMatchObject({ quota: 1024 * 1024, own: true, ownMb: 1 });
    const [row] = await db().select().from(audit).where(and(eq(audit.subjectId, a.id), eq(audit.action, "space.upload_quota")));
    expect(row).toMatchObject({ actorId: admin.id, detail: { from: null, to: 1 } });
  });

  it("refuses an upload past it, saying what the space uses and what its quota is", async () => {
    expect(await upload(a.id, six)).toMatchObject({ ok: true });
    expect(await spaceUsage(db(), a.id)).toBe(600 * KB);
    const over = await upload(a.id, randomBytes(600 * KB));
    expect(over).toEqual({
      ok: false,
      reason: "over-quota",
      used: 600 * KB,
      quota: 1024 * KB,
      message: "This space has used 600 KB of its 1 MB upload quota, and this file (600 KB) would take it past that. Remove files from it (and empty them from the trash), or ask a manager to raise its quota.",
    });
    expect(refused(over as Extract<typeof over, { ok: false }>).status).toBe(413);
    expect(await spaceUsage(db(), a.id)).toBe(600 * KB);
  });

  it("counts the same bytes once in a space: another copy costs it nothing", async () => {
    const again = await upload(a.id, six, "copy.bin");
    expect(again).toMatchObject({ ok: true });
    if (!again.ok) return;
    expect(await uploadFileVersion({ actor: { id: member.id, kind: "person" }, organisationId: member.organisationId, pageId: again.pageId, fileName: "copy.bin", body: bytes(six) })).toMatchObject({ ok: true, version: 2 });
    expect(await spaceUsage(db(), a.id)).toBe(600 * KB);
  });

  it("counts the same bytes in every space that holds them, whatever the store keeps once", async () => {
    expect(await spaceUsage(db(), b.id)).toBe(0);
    expect(await upload(b.id, six)).toMatchObject({ ok: true });
    expect(await spaceUsage(db(), b.id)).toBe(600 * KB);
    expect(await upload(b.id, randomBytes(500 * KB))).toMatchObject({ ok: false, reason: "over-quota" });
  });

  it("holds a new version and a doc's image to it, and a full space takes nothing before its bytes are read", async () => {
    await setSpaceQuota(db(), admin, b.id, 0);
    const page = await upload(b.id, randomBytes(100 * KB));
    if (!page.ok) throw new Error(page.message);
    await setSpaceQuota(db(), admin, b.id, 1);
    // 700 KB held, 1 MB quota.
    expect(await uploadFileVersion({ actor: { id: member.id, kind: "person" }, organisationId: member.organisationId, pageId: page.pageId, fileName: "f.bin", body: bytes(randomBytes(400 * KB)) })).toMatchObject({ ok: false, reason: "over-quota" });
    await setSpaceQuota(db(), admin, b.id, null);
    expect(await spaceQuota(db(), b.id)).toMatchObject({ own: false, ownMb: null });
    await setSpaceQuota(db(), admin, b.id, 1);

    const docSpace = await seedSpace(org, { name: "Quota docs", visibility: "org", members: [[admin.id, "manage"], [member.id, "edit"]] });
    const { createPage } = await import("@/lib/pages/write");
    const doc = await createPage(db(), member, { spaceId: docSpace.id, title: "With a picture" });
    await setSpaceQuota(db(), admin, docSpace.id, 1);
    expect(await upload(docSpace.id, randomBytes(1024 * KB))).toMatchObject({ ok: true });
    const image = await uploadDocImage({ actor: { id: member.id, kind: "person" }, organisationId: member.organisationId, pageId: doc.id, body: bytes(PNG) });
    expect(image).toMatchObject({ ok: false, reason: "over-quota", message: expect.stringContaining("so nothing more can be uploaded to it") });
  });

  it("is taken after the space's tree lock when an upload makes a page, as every other new page takes them, so two at once never deadlock", async () => {
    const { sql } = await import("drizzle-orm");
    const { lockSpace } = await import("@/lib/pages/write");
    const { QUOTA_LOCK } = await import("./quota");
    const space = await seedSpace(org, { name: "Quota order", visibility: "org", members: [[admin.id, "manage"], [member.id, "edit"]] });
    await setSpaceQuota(db(), admin, space.id, 1);
    let uploaded: Promise<unknown> = Promise.resolve();
    // An artifact or a template copy being made in the space meanwhile: the tree lock first, then the quota lock.
    await db().transaction(async (tx) => {
      await lockSpace(tx, space.id);
      uploaded = upload(space.id, randomBytes(KB)).then((r) => r, (e: unknown) => e);
      for (let tries = 0; ; tries++) {
        const [waiting] = (await db().execute(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)) as unknown as Array<{ n: number }>;
        if (waiting!.n > 0) break;
        if (tries > 400) throw new Error("The upload never waited for the tree lock.");
        await new Promise((r) => setTimeout(r, 25));
      }
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${space.id}))`);
    });
    expect(await uploaded).toMatchObject({ ok: true });
  });

  it("is taken before the row lock on the bytes, as an upload takes them, so an artifact and an upload of the same bytes at once never deadlock", async () => {
    const { createHash } = await import("node:crypto");
    const { sql } = await import("drizzle-orm");
    const { QUOTA_LOCK } = await import("./quota");
    const { saveArtifact } = await import("@/lib/artifacts/write");
    const space = await seedSpace(org, { name: "Quota and bytes", visibility: "org", members: [[admin.id, "manage"], [member.id, "edit"]] });
    await setSpaceQuota(db(), admin, space.id, 1);
    const html = `<!doctype html><title>Order</title><p>${randomBytes(8).toString("hex")}</p>`;
    let saved: Promise<unknown> = Promise.resolve();
    // An upload of the same bytes meanwhile: the quota lock first, then the bytes' row (`holdBlob`).
    await db().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${QUOTA_LOCK}, hashtext(${space.id}))`);
      saved = saveArtifact({ actor: { id: member.id, kind: "person" }, viewer: member, target: { spaceId: space.id, parentId: null, title: "Order" }, html, channel: "editor" }).then((r) => r, (e: unknown) => e);
      for (let tries = 0; ; tries++) {
        const [waiting] = (await db().execute(sql`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)) as unknown as Array<{ n: number }>;
        if (waiting!.n > 0) break;
        if (tries > 400) throw new Error("The artifact never waited for the quota lock.");
        await new Promise((r) => setTimeout(r, 25));
      }
      await tx.execute(sql`SELECT size FROM blobs WHERE hash = ${createHash("sha256").update(html).digest("hex")} FOR NO KEY UPDATE`);
    });
    expect(await saved).toMatchObject({ ok: true });
  });

  it("refuses the same way over MCP, with the numbers", async () => {
    await setAiWritesDirectly(db(), admin, a.id, true);
    const ctx = { user: { id: member.id, organisationId: member.organisationId, role: member.role, kind: "person" as const, name: member.name }, keyRef: "key_test", sessionId: "mcs_quota" };
    const res = await handleMcpMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "save_page", arguments: { space: a.slug, title: "Big", file_name: "big.bin", content_base64: randomBytes(600 * KB).toString("base64"), base_version: null, idempotency_key: newId("job") } } },
      ctx,
      libraryToolset,
    );
    const result = res!.result as { isError?: boolean; structuredContent?: Record<string, unknown> };
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ error: "over-quota", used_bytes: 600 * KB, quota_bytes: 1024 * KB, message: expect.stringContaining("of its 1 MB upload quota") });
  });

  it("is set by a manager over MCP too, once per idempotency key", async () => {
    const ctx: McpCtx = { user: { id: admin.id, organisationId: admin.organisationId, role: "admin", kind: "person", name: admin.name }, keyRef: "key_test", sessionId: "mcs_quota_admin" };
    const set = async (quota_mb: number | null, idempotency_key: string, who = ctx) =>
      ((await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "set_space_quota", arguments: { space: a.slug, quota_mb, idempotency_key } } }, who, libraryToolset))!.result as { structuredContent: Record<string, unknown> }).structuredContent;
    const key = newId("job");
    expect(await set(2, key)).toMatchObject({ quota_bytes: 2 * 1024 * 1024, used_bytes: 600 * KB, own_quota: true, replayed: false });
    expect(await set(2, key)).toMatchObject({ replayed: true });
    expect(await set(3, key)).toMatchObject({ error: "refused" });
    const asMember: McpCtx = { ...ctx, user: { ...ctx.user, id: member.id, role: "member" } };
    expect(await set(5, newId("job"), asMember)).toMatchObject({ error: "forbidden" });
    expect(await spaceQuota(db(), a.id)).toMatchObject({ ownMb: 2 });
  });
});
