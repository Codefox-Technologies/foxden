import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";
import { MAX_FILE_BYTES, TRANSFER_TOKEN_TTL_MS } from "@/suite-mcp/files";

/**
 * The gateway's file store against real Postgres (migration `0040_suite_files`):
 *
 * 1. Only the owner reads, lists or deletes a file: another person's id is
 *    answered as an unknown one, by every read path.
 * 2. Every create, read and delete is in the audit log, and no audit row
 *    carries a file's bytes.
 * 3. The organisation's quota holds, expired files are never read and the
 *    purge deletes them, and a captured file seen twice is kept once.
 * 4. The transfer routes: an upload URL and a download URL each work once
 *    (a reused token, two racing requests), never after 15 minutes, never for
 *    another file or a suspended owner, and an upload is refused past 50 MB.
 *    An upload URL is spent only by a stored upload: one refused for its size,
 *    the quota or a broken body can be sent again, and one accepted before the
 *    URL lapsed is stored even if it finishes after (the purge waits for it).
 * 5. The bytes are the object store's (migration 0041; here the local volume
 *    `productObjectStore` falls back to with no Library link): a file's row
 *    holds only its key, a delete and the purge remove the object, a store
 *    failure leaves no reservation behind, and a file from before 0041 is
 *    still read from its row until it is moved.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

describe("suite files", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let svc: typeof import("@/modules/suite-files/service");
  let token: typeof import("@/modules/suite-files/token");
  let upload: typeof import("@/app/api/suite/files/upload/[token]/route");
  let download: typeof import("@/app/api/suite/files/download/[token]/route");

  const orgId = newId("org");
  const otherOrg = newId("org");
  const mo = newId("idn");
  const eve = newId("idn");
  const zed = newId("idn");
  const MO = { identityId: mo, orgId };
  const EVE = { identityId: eve, orgId };
  const ZED = { identityId: zed, orgId: otherOrg };

  const ctx = (t: string) => ({ params: Promise.resolve({ token: t }) });
  const putReq = (t: string, body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request(`https://admin.test/api/suite/files/upload/${t}`, { method: "PUT", body, headers, duplex: "half" } as RequestInit);
  const getReq = (t: string) => new Request(`https://admin.test/api/suite/files/download/${t}`);

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    svc = await import("@/modules/suite-files/service");
    token = await import("@/modules/suite-files/token");
    upload = await import("@/app/api/suite/files/upload/[token]/route");
    download = await import("@/app/api/suite/files/download/[token]/route");
    await db.insert(schema.orgs).values([
      { id: orgId, name: `Org ${orgId}`, kind: "client" },
      { id: otherOrg, name: `Org ${otherOrg}`, kind: "client" },
    ]);
    await db.insert(schema.identities).values([
      { id: mo, email: `${mo}@test.local`, orgId },
      { id: eve, email: `${eve}@test.local`, orgId },
      { id: zed, email: `${zed}@test.local`, orgId: otherOrg },
    ]);
  }, 30_000);

  afterAll(async () => {
    const ids = [mo, eve, zed];
    const files = await db.select({ id: schema.suiteFiles.id }).from(schema.suiteFiles).where(orm.inArray(schema.suiteFiles.ownerIdentityId, ids));
    if (files.length) await db.delete(schema.auditLog).where(orm.inArray(schema.auditLog.entityId, files.map((f) => f.id)));
    await db.delete(schema.auditLog).where(orm.inArray(schema.auditLog.actorIdentityId, ids));
    await db.delete(schema.suiteFiles).where(orm.inArray(schema.suiteFiles.ownerIdentityId, ids));
    await db.delete(schema.identities).where(orm.inArray(schema.identities.id, ids));
    await db.delete(schema.orgs).where(orm.inArray(schema.orgs.id, [orgId, otherOrg]));
  });

  const auditFor = (id: string) =>
    db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.entityId, id)).orderBy(schema.auditLog.createdAt);

  it("stores a file with its type sniffed from the bytes, and audits the create without the bytes", async () => {
    const made = await svc.createFile(db, MO, { fileName: "notes.txt", bytes: Buffer.from("%PDF-1.7\nsecret body"), source: "upload", mimeHint: "text/plain" });
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(made.file).toMatchObject({ mimeType: "application/pdf", size: 20, source: "upload" });
    const rows = await auditFor(made.file.id);
    expect(rows.map((r) => r.action)).toEqual(["suite_file.created"]);
    expect(JSON.stringify(rows)).not.toContain("secret body");
  });

  it("answers another person's file id as an unknown one: read, meta, list, delete, download URL", async () => {
    const made = await svc.createFile(db, MO, { fileName: "mine.txt", bytes: Buffer.from("mo's"), source: "written" });
    if (!made.ok) throw new Error("create failed");
    const id = made.file.id;
    expect(await svc.readFile(db, EVE, id, "read")).toBeNull();
    expect(await svc.readFile(db, ZED, id, "handle")).toBeNull();
    expect(await svc.fileMeta(db, EVE, id)).toBeNull();
    expect(await svc.mintDownloadToken(db, EVE, id)).toBeNull();
    expect(await svc.deleteFile(db, EVE, id)).toBe(false);
    const eveList = await svc.listFiles(db, EVE, { limit: 100 });
    expect("files" in eveList && eveList.files.map((f) => f.id)).not.toContain(id);
    // The owner still has it, and the read is audited with its purpose.
    const read = await svc.readFile(db, MO, id, "handle", { product: "corsac", tool: "corsac_create_document" });
    expect(read?.bytes.toString()).toBe("mo's");
    const rows = await auditFor(id);
    expect(rows.map((r) => r.action)).toEqual(["suite_file.created", "suite_file.read"]);
    expect(rows[1]?.after).toMatchObject({ purpose: "handle", product: "corsac" });
    expect(await svc.deleteFile(db, MO, id)).toBe(true);
    expect((await auditFor(id)).map((r) => r.action)).toContain("suite_file.deleted");
    expect(await svc.readFile(db, MO, id, "read")).toBeNull();
  });

  it("audits a kept window's read through the store from the metadata it already read, as the same row as before", async () => {
    // Was: noteRead read the file's metadata again after the gateway's own ownership check.
    const made = await svc.createFile(db, MO, { fileName: "kept.txt", bytes: Buffer.from("kept window"), source: "written" });
    if (!made.ok) throw new Error("create failed");
    const store = svc.suiteFileStore(db, MO, (path) => `https://admin.test${path}`);
    const meta = await store.meta(made.file.id);
    expect(meta).not.toBeNull();
    const select = vi.spyOn(db, "select");
    try {
      await store.noteRead(meta!, "read");
      expect(select).not.toHaveBeenCalled();
    } finally {
      select.mockRestore();
    }
    const rows = await auditFor(made.file.id);
    expect(rows.map((r) => r.action)).toEqual(["suite_file.created", "suite_file.read"]);
    expect(rows[1]).toMatchObject({ actorIdentityId: mo, entityType: "suite_file" });
    expect(rows[1]?.after).toEqual({ purpose: "read", size: made.file.size, kept: true });
  });

  it("lists the owner's files newest first, a keyset page at a time", async () => {
    for (const n of [1, 2, 3]) await svc.createFile(db, EVE, { fileName: `p${n}.txt`, bytes: Buffer.from(`p${n}`), source: "written" });
    const first = await svc.listFiles(db, EVE, { limit: 2 });
    if (!("files" in first)) throw new Error("bad page");
    expect(first.files.map((f) => f.fileName)).toEqual(["p3.txt", "p2.txt"]);
    const next = await svc.listFiles(db, EVE, { limit: 2, cursor: first.nextCursor });
    if (!("files" in next)) throw new Error("bad page");
    expect(next.files.map((f) => f.fileName)).toEqual(["p1.txt"]);
    expect(next.nextCursor).toBeNull();
    expect(await svc.listFiles(db, EVE, { limit: 2, cursor: "garbage" })).toEqual({ invalidCursor: true });
  });

  it("keeps a captured file seen twice once", async () => {
    const input = { fileName: "c.pdf", bytes: Buffer.from("%PDF-1.4 same"), source: "captured" as const, product: "corsac", tool: "corsac_download_document" };
    const a = await svc.createFile(db, ZED, input);
    const b = await svc.createFile(db, ZED, input);
    expect(a.ok && b.ok && a.file.id === b.file.id).toBe(true);
    expect(b.ok && b.reused).toBe(true);
  });

  it("holds the organisation to its quota, counting every member's live files", async () => {
    // Twenty-one 50 MB reservations (pending rows carry no bytes) put the organisation past 1 GB.
    const later = new Date(Date.now() + 60_000);
    await db.insert(schema.suiteFiles).values(
      Array.from({ length: 21 }, () => ({
        id: newId("fil"),
        orgId: otherOrg,
        ownerIdentityId: zed,
        fileName: "reserved",
        mimeType: "application/octet-stream",
        sizeBytes: MAX_FILE_BYTES,
        status: "pending" as const,
        source: "upload" as const,
        expiresAt: later,
      })),
    );
    expect(await svc.createFile(db, ZED, { fileName: "one.txt", bytes: Buffer.from("x"), source: "written" })).toMatchObject({ ok: false, code: "quota_exceeded" });
    expect(await svc.createPendingFile(db, ZED, { fileName: "big.zip" })).toMatchObject({ ok: false, code: "quota_exceeded" });
    // Another organisation is untouched.
    expect((await svc.createFile(db, MO, { fileName: "fine.txt", bytes: Buffer.from("x"), source: "written" })).ok).toBe(true);
    await db.delete(schema.suiteFiles).where(orm.and(orm.eq(schema.suiteFiles.orgId, otherOrg), orm.eq(schema.suiteFiles.fileName, "reserved")));
  });

  it("refuses a looping agent a 21st live pending upload: no row, no audit, no URL; a stored or lapsed one frees its slot", async () => {
    const pendingOf = async (identityId: string) =>
      (
        await db
          .select({ id: schema.suiteFiles.id })
          .from(schema.suiteFiles)
          .where(orm.and(orm.eq(schema.suiteFiles.ownerIdentityId, identityId), orm.eq(schema.suiteFiles.status, "pending")))
      ).length;
    const made = [];
    for (let i = 0; i < svc.MAX_PENDING_UPLOADS; i++) {
      const p = await svc.createPendingFile(db, EVE, { fileName: `loop${i}.bin` });
      if (!p.ok) throw new Error(`pending ${i} refused: ${p.code}`);
      made.push(p);
    }
    const auditsBefore = (await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.actorIdentityId, eve))).length;
    expect(await svc.createPendingFile(db, EVE, { fileName: "one-more.bin" })).toEqual({ ok: false, code: "too_many_pending", pending: svc.MAX_PENDING_UPLOADS });
    expect(await pendingOf(eve)).toBe(svc.MAX_PENDING_UPLOADS);
    expect((await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.actorIdentityId, eve))).length).toBe(auditsBefore);
    // Through the gateway's port it is a refusal too, with no upload URL.
    const store = svc.suiteFileStore(db, EVE, (path) => `https://admin.test${path}`);
    expect(await store.createPending({ fileName: "via-port.bin" })).toEqual({ ok: false, code: "too_many_pending", pending: svc.MAX_PENDING_UPLOADS });
    // Another person in the same organisation is not held to eve's count.
    const mos = await svc.createPendingFile(db, MO, { fileName: "mo-not-capped.bin" });
    expect(mos.ok).toBe(true);
    if (mos.ok) await svc.deleteFile(db, MO, mos.file.id);
    // A stored upload frees its slot...
    const first = made[0]!;
    expect((await upload.PUT(putReq(first.token, "landed"), ctx(first.token))).status).toBe(201);
    expect((await svc.createPendingFile(db, EVE, { fileName: "after-store.bin" })).ok).toBe(true);
    expect(await svc.createPendingFile(db, EVE, { fileName: "full-again.bin" })).toMatchObject({ ok: false, code: "too_many_pending" });
    // ...and so does one whose upload URL has lapsed.
    await db
      .update(schema.suiteFiles)
      .set({ createdAt: new Date(Date.now() - 20 * 60_000), expiresAt: new Date(Date.now() - 1_000) })
      .where(orm.eq(schema.suiteFiles.id, made[1]!.file.id));
    expect((await svc.createPendingFile(db, EVE, { fileName: "after-lapse.bin" })).ok).toBe(true);
    await db.delete(schema.suiteFiles).where(orm.and(orm.eq(schema.suiteFiles.ownerIdentityId, eve), orm.eq(schema.suiteFiles.status, "pending")));
  });

  it("stores a Uint8Array that is a slice of a larger buffer as exactly its own bytes, by create and by upload", async () => {
    // The bytes are passed to the driver as a view, not copied: a view that lost its offset would store the neighbours.
    const backing = new TextEncoder().encode("xxxxthe bytesyyyy");
    const slice = backing.subarray(4, 13);
    const made = await svc.createFile(db, MO, { fileName: "slice.txt", bytes: slice, source: "written" });
    if (!made.ok) throw new Error("create failed");
    expect(made.file.size).toBe(9);
    expect((await svc.readFile(db, MO, made.file.id, "read"))?.bytes.toString()).toBe("the bytes");
    const pending = await svc.createPendingFile(db, MO, { fileName: "slice-up.txt" });
    if (!pending.ok) throw new Error("pending failed");
    const accepted = await svc.checkTransferToken(db, pending.token, "upload");
    if (!accepted.ok) throw new Error("not accepted");
    expect(await svc.completeUpload(db, accepted, slice)).toMatchObject({ ok: true, file: { size: 9 } });
    expect((await svc.readFile(db, MO, pending.file.id, "read"))?.bytes.toString()).toBe("the bytes");
  });

  it("never reads an expired file, and the purge deletes it with one audit row", async () => {
    const made = await svc.createFile(db, MO, { fileName: "old.txt", bytes: Buffer.from("old"), source: "written" });
    if (!made.ok) throw new Error("create failed");
    await db.update(schema.suiteFiles).set({ createdAt: new Date(Date.now() - 10_000), expiresAt: new Date(Date.now() - 1_000) }).where(orm.eq(schema.suiteFiles.id, made.file.id));
    expect(await svc.readFile(db, MO, made.file.id, "read")).toBeNull();
    expect(await svc.purgeExpiredSuiteFiles(db)).toBeGreaterThanOrEqual(1);
    const [left] = await db.select().from(schema.suiteFiles).where(orm.eq(schema.suiteFiles.id, made.file.id));
    expect(left).toBeUndefined();
    const [purged] = await db.select().from(schema.auditLog).where(orm.and(orm.eq(schema.auditLog.action, "suite_file.purged"))).orderBy(orm.desc(schema.auditLog.createdAt)).limit(1);
    expect((purged?.after as { ids: string[] }).ids).toContain(made.file.id);
  });

  it("the database refuses a ready file whose size is not its bytes' size", async () => {
    await expect(
      db.insert(schema.suiteFiles).values({
        id: newId("fil"), orgId, ownerIdentityId: mo, fileName: "lie", mimeType: "text/plain", sizeBytes: 1,
        sha256: "0".repeat(64), bytes: Buffer.from("two"), status: "ready", source: "upload", expiresAt: new Date(Date.now() + 60_000),
      }),
    ).rejects.toThrow();
  });

  describe("transfer routes", () => {
    it("an upload URL works once: the file is stored, sniffed and audited; the same URL again is refused", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "data.csv", mimeHint: "text/csv" });
      if (!pending.ok) throw new Error("pending failed");
      const res = await upload.PUT(putReq(pending.token, "a,b\n1,2\n"), ctx(pending.token));
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ file_id: pending.file.id, mime_type: "text/csv", size: 8 });
      const again = await upload.PUT(putReq(pending.token, "other"), ctx(pending.token));
      expect(again.status).toBe(410);
      expect(await again.json()).toEqual({ error: "used" });
      const read = await svc.readFile(db, MO, pending.file.id, "read");
      expect(read?.bytes.toString()).toBe("a,b\n1,2\n");
      expect((await auditFor(pending.file.id)).map((r) => r.action)).toEqual(["suite_file.upload_started", "suite_file.created", "suite_file.read"]);
    });

    it("refuses an upload past 50 MB by its declared length, before reading it", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "huge.bin" });
      if (!pending.ok) throw new Error("pending failed");
      const res = await upload.PUT(putReq(pending.token, "x", { "content-length": String(MAX_FILE_BYTES + 1) }), ctx(pending.token));
      expect(res.status).toBe(413);
      expect(await svc.fileMeta(db, MO, pending.file.id)).toBeNull();
    });

    const tokensFor = (fileId: string) => db.select().from(schema.suiteFileTokens).where(orm.eq(schema.suiteFileTokens.fileId, fileId));

    it("an upload refused for its size or a broken body does not spend the URL: the same URL then succeeds", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "retry.txt" });
      if (!pending.ok) throw new Error("pending failed");
      const tooBig = await upload.PUT(putReq(pending.token, "x", { "content-length": String(MAX_FILE_BYTES + 1) }), ctx(pending.token));
      expect(tooBig.status).toBe(413);
      const broken = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode("half"));
          c.error(new Error("connection dropped"));
        },
      });
      const dropped = await upload.PUT(putReq(pending.token, broken), ctx(pending.token));
      expect(dropped.status).toBe(400);
      expect(await tokensFor(pending.file.id)).toHaveLength(0);
      const res = await upload.PUT(putReq(pending.token, "whole"), ctx(pending.token));
      expect(res.status).toBe(201);
      expect((await svc.readFile(db, MO, pending.file.id, "read"))?.bytes.toString()).toBe("whole");
      expect(await tokensFor(pending.file.id)).toHaveLength(1);
    });

    it("an upload refused for the quota does not spend the URL: once there is room, the same URL succeeds", async () => {
      const pending = await svc.createPendingFile(db, ZED, { fileName: "later.txt" });
      if (!pending.ok) throw new Error("pending failed");
      const later = new Date(Date.now() + 60_000);
      await db.insert(schema.suiteFiles).values(
        Array.from({ length: 21 }, () => ({
          id: newId("fil"), orgId: otherOrg, ownerIdentityId: zed, fileName: "reserved", mimeType: "application/octet-stream",
          sizeBytes: MAX_FILE_BYTES, status: "pending" as const, source: "upload" as const, expiresAt: later,
        })),
      );
      try {
        const full = await upload.PUT(putReq(pending.token, "fits later"), ctx(pending.token));
        expect(full.status).toBe(507);
        expect(await full.json()).toEqual({ error: "quota_exceeded" });
      } finally {
        await db.delete(schema.suiteFiles).where(orm.and(orm.eq(schema.suiteFiles.orgId, otherOrg), orm.eq(schema.suiteFiles.fileName, "reserved")));
      }
      expect(await tokensFor(pending.file.id)).toHaveLength(0);
      const res = await upload.PUT(putReq(pending.token, "fits later"), ctx(pending.token));
      expect(res.status).toBe(201);
    });

    it("a stored upload's URL replayed is refused as used, unread, and the file keeps the first bytes", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "once.txt" });
      if (!pending.ok) throw new Error("pending failed");
      expect((await upload.PUT(putReq(pending.token, "first"), ctx(pending.token))).status).toBe(201);
      const replay = await upload.PUT(putReq(pending.token, "second"), ctx(pending.token));
      expect(replay.status).toBe(410);
      expect(await replay.json()).toEqual({ error: "used" });
      expect((await svc.readFile(db, MO, pending.file.id, "read"))?.bytes.toString()).toBe("first");
    });

    it("an upload accepted before its URL lapsed and completed after is stored, and the purge in between keeps its row", async () => {
      const now = Date.now();
      // Minted so the URL lapses one second from now.
      const pending = await svc.createPendingFile(db, MO, { fileName: "slow.txt" }, new Date(now - TRANSFER_TOKEN_TTL_MS + 1_000));
      if (!pending.ok) throw new Error("pending failed");
      const accepted = await svc.checkTransferToken(db, pending.token, "upload", new Date(now));
      if (!accepted.ok) throw new Error(`not accepted: ${accepted.code}`);
      // The body finishes streaming five seconds later, past the URL's expiry; the hourly purge runs meanwhile.
      const finished = new Date(now + 5_000);
      await svc.purgeExpiredSuiteFiles(db, finished);
      const done = await svc.completeUpload(db, accepted, Buffer.from("slow but sure"), finished);
      expect(done).toMatchObject({ ok: true, file: { id: pending.file.id, size: 13 } });
      // A new PUT with the lapsed URL is refused as expired.
      const late = await svc.checkTransferToken(db, pending.token, "upload", finished);
      expect(late).toEqual({ ok: false, code: "expired" });
    });

    it("the purge deletes a pending file only once the completion grace past its URL has passed", async () => {
      const now = new Date();
      const recent = newId("fil");
      const stale = newId("fil");
      const pendingRow = (id: string, expiresAt: Date) => ({
        id, orgId, ownerIdentityId: mo, fileName: "p", mimeType: "application/octet-stream",
        status: "pending" as const, source: "upload" as const, createdAt: new Date(expiresAt.getTime() - TRANSFER_TOKEN_TTL_MS), expiresAt,
      });
      await db.insert(schema.suiteFiles).values([
        pendingRow(recent, new Date(now.getTime() - 1_000)),
        pendingRow(stale, new Date(now.getTime() - svc.UPLOAD_COMPLETION_GRACE_MS - 1_000)),
      ]);
      await svc.purgeExpiredSuiteFiles(db, now);
      const left = await db.select({ id: schema.suiteFiles.id }).from(schema.suiteFiles).where(orm.inArray(schema.suiteFiles.id, [recent, stale]));
      expect(left.map((r) => r.id)).toEqual([recent]);
      await db.delete(schema.suiteFiles).where(orm.eq(schema.suiteFiles.id, recent));
    });

    it("two uploads racing with one URL store once between them", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "race-up.txt" });
      if (!pending.ok) throw new Error("pending failed");
      const bodies = ["one", "two", "three"];
      const results = await Promise.all(bodies.map((b) => upload.PUT(putReq(pending.token, b), ctx(pending.token))));
      expect(results.map((r) => r.status).sort()).toEqual([201, 410, 410]);
      const stored = (await svc.readFile(db, MO, pending.file.id, "read"))?.bytes.toString();
      expect(bodies).toContain(stored);
      expect(await tokensFor(pending.file.id)).toHaveLength(1);
      expect((await auditFor(pending.file.id)).filter((r) => r.action === "suite_file.created")).toHaveLength(1);
      // The service's own guard, with every completion already past the check: one stores, the rest find it gone.
      const second = await svc.createPendingFile(db, MO, { fileName: "race-svc.txt" });
      if (!second.ok) throw new Error("pending failed");
      const accepted = await svc.checkTransferToken(db, second.token, "upload");
      if (!accepted.ok) throw new Error("not accepted");
      const done = await Promise.all(bodies.map((b) => svc.completeUpload(db, accepted, Buffer.from(b))));
      expect(done.filter((d) => d.ok)).toHaveLength(1);
      expect(done.filter((d) => !d.ok).map((d) => !d.ok && d.code)).toEqual(["gone", "gone"]);
    });

    it("refuses an upload token presented as a download, and a download token presented as an upload", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "x.txt" });
      if (!pending.ok) throw new Error("pending failed");
      expect((await download.GET(getReq(pending.token), ctx(pending.token))).status).toBe(403);
      const made = await svc.createFile(db, MO, { fileName: "d.txt", bytes: Buffer.from("d"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const minted = await svc.mintDownloadToken(db, MO, made.file.id);
      expect((await upload.PUT(putReq(minted!.token, "x"), ctx(minted!.token))).status).toBe(403);
    });

    it("a download URL works once, as an attachment that is never sniffed", async () => {
      const made = await svc.createFile(db, MO, { fileName: "page.html", bytes: Buffer.from("<script>alert(1)</script>"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const minted = await svc.mintDownloadToken(db, MO, made.file.id);
      const res = await download.GET(getReq(minted!.token), ctx(minted!.token));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="page\.html"/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("<script>alert(1)</script>");
      const again = await download.GET(getReq(minted!.token), ctx(minted!.token));
      expect(again.status).toBe(410);
    });

    it("two requests racing with one download token get one file between them", async () => {
      const made = await svc.createFile(db, MO, { fileName: "race.txt", bytes: Buffer.from("r"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const minted = await svc.mintDownloadToken(db, MO, made.file.id);
      const results = await Promise.all([1, 2, 3].map(() => download.GET(getReq(minted!.token), ctx(minted!.token))));
      expect(results.map((r) => r.status).sort()).toEqual([200, 410, 410]);
    });

    it("a download whose file is deleted between the token's check and its redemption is not_found, not a 500", async () => {
      const made = await svc.createFile(db, MO, { fileName: "gone.txt", bytes: Buffer.from("g"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const minted = await svc.mintDownloadToken(db, MO, made.file.id);
      // The delete lands after `checkTransferToken` read the file and before the jti row (an FK to it) is inserted.
      const racing = new Proxy(db, {
        get(target, prop, receiver) {
          if (prop !== "insert") return Reflect.get(target, prop, receiver);
          return (table: typeof schema.suiteFileTokens) => ({
            values: async (row: typeof schema.suiteFileTokens.$inferInsert) => {
              await svc.deleteFile(target, MO, made.file.id);
              return target.insert(table).values(row);
            },
          });
        },
      });
      expect(await svc.redeemTransferToken(racing, minted!.token, "download")).toEqual({ ok: false, code: "not_found" });
      expect(await tokensFor(made.file.id)).toHaveLength(0);
    });

    it("refuses an expired token, as expired, without redeeming it", async () => {
      const made = await svc.createFile(db, MO, { fileName: "e.txt", bytes: Buffer.from("e"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const old = token.mintTransferToken("download", made.file.id, mo, Date.now() - TRANSFER_TOKEN_TTL_MS - 1);
      const res = await download.GET(getReq(old.token), ctx(old.token));
      expect(res.status).toBe(410);
      expect(await res.json()).toEqual({ error: "expired" });
    });

    it("refuses a token for another person's file, and a token whose file id was swapped", async () => {
      const mine = await svc.createFile(db, MO, { fileName: "m.txt", bytes: Buffer.from("m"), source: "written" });
      const theirs = await svc.createFile(db, EVE, { fileName: "e.txt", bytes: Buffer.from("eve's"), source: "written" });
      if (!mine.ok || !theirs.ok) throw new Error("create failed");
      // Signed by Admin for mo, but naming eve's file: the owner read from the row is not who it was signed for.
      const forged = token.mintTransferToken("download", theirs.file.id, mo);
      expect((await download.GET(getReq(forged.token), ctx(forged.token))).status).toBe(403);
      const minted = await svc.mintDownloadToken(db, MO, mine.file.id);
      const swapped = minted!.token.replace(mine.file.id, theirs.file.id);
      expect((await download.GET(getReq(swapped), ctx(swapped))).status).toBe(403);
    });

    it("through the live gateway route: write, hand to a product by handle, capture its file, upload by URL, read as a resource", async () => {
      const { resetEnvCacheForTests } = await import("@/config/env");
      const keys = await import("@/modules/mcp-keys/service");
      const { fileToolResult } = await import("@codefox/shared/mcp/file-result.ts");
      const { toWireResult } = await import("@codefox/shared/mcp/server.ts");
      process.env.RECALL_ORIGIN = "https://meet.test";
      resetEnvCacheForTests();
      const route = await import("@/app/api/suite/mcp/route");
      await db.insert(schema.appGrants).values([
        { id: newId("grt"), identityId: mo, app: "recall", role: "member", grantedBy: mo },
        { id: newId("grt"), identityId: eve, app: "recall", role: "member", grantedBy: eve },
      ]);
      await db.insert(schema.appIdentities).values([
        { id: newId("lnk"), identityId: mo, app: "recall", externalUserId: `arc_${mo}` },
        { id: newId("lnk"), identityId: eve, app: "recall", externalUserId: `arc_${eve}` },
      ]);
      const recording = Buffer.from("%PDF-1.4 meeting notes");
      const sent: Array<Record<string, unknown>> = [];
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { method: string; params?: { name: string; arguments?: Record<string, unknown> } };
        let result: unknown;
        if (body.method === "tools/list") {
          result = { tools: ["attach_file", "download_recording"].map((name) => ({ name, inputSchema: { type: "object" } })) };
        } else if (body.params?.name === "download_recording") {
          result = toWireResult(fileToolResult({ bytes: recording, mimeType: "application/pdf", fileName: "notes.pdf" }, { meeting_id: "m1" }));
        } else {
          sent.push(body.params?.arguments ?? {});
          result = { content: [{ type: "text", text: "attached" }] };
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { headers: { "content-type": "application/json" } });
      });
      try {
        const moKey = (await keys.createSuiteKey(db, { identityId: mo, label: "files", actorIdentityId: mo })).token;
        const eveKey = (await keys.createSuiteKey(db, { identityId: eve, label: "files", actorIdentityId: eve })).token;
        const post = async (bearer: string, method: string, params: Record<string, unknown>) =>
          (await (
            await route.POST(
              new Request("https://admin.test/api/suite/mcp", {
                method: "POST",
                headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
              }),
            )
          ).json()) as { result?: { structuredContent?: Record<string, unknown>; content: Array<{ type: string; uri?: string; text?: string }>; isError?: boolean }; error?: { code: number } };
        const callTool = (bearer: string, name: string, args: Record<string, unknown>) => post(bearer, "tools/call", { name, arguments: args });

        const written = await callTool(moKey, "foxden_write_file", { file_name: "agenda.md", content: "# Agenda" });
        const fileId = written.result?.structuredContent?.file_id as string;
        expect(fileId).toMatch(/^fil_/);

        await callTool(moKey, "arctic_attach_file", { file: `foxden-file:${fileId}` });
        expect(sent[0]).toEqual({ file: Buffer.from("# Agenda").toString("base64") });

        // Eve holds the same product, but not mo's file: nothing reaches Arctic.
        const stolen = await callTool(eveKey, "arctic_attach_file", { file: `foxden-file:${fileId}` });
        expect(stolen.result?.isError).toBe(true);
        expect(sent).toHaveLength(1);

        const captured = await callTool(moKey, "arctic_download_recording", { meeting_id: "m1" });
        const capturedId = captured.result?.structuredContent?.codefox_file_id as string;
        const [row] = await db.select().from(schema.suiteFiles).where(orm.eq(schema.suiteFiles.id, capturedId));
        expect(row).toMatchObject({ source: "captured", sourceProduct: "recall", sourceTool: "arctic_download_recording", ownerIdentityId: mo, mimeType: "application/pdf" });
        expect(row?.bytes).toBeNull();
        expect((await svc.readFile(db, MO, capturedId, "read"))?.bytes).toEqual(recording);

        const pending = await callTool(moKey, "foxden_upload_file", { file_name: "big.csv" });
        const uploadUrl = pending.result?.structuredContent?.upload_url as string;
        const t = uploadUrl.split("/api/suite/files/upload/")[1]!;
        expect((await upload.PUT(putReq(t, "a,b\n"), ctx(t))).status).toBe(201);

        const listed = await post(moKey, "resources/list", {});
        const uris = (listed.result as unknown as { resources: Array<{ uri: string }> }).resources.map((r) => r.uri);
        expect(uris).toEqual(expect.arrayContaining([`foxden://files/${fileId}`, `foxden://files/${capturedId}`]));
        const read = await post(moKey, "resources/read", { uri: `foxden://files/${fileId}` });
        expect((read.result as unknown as { contents: Array<{ text: string }> }).contents[0]?.text).toBe("# Agenda");
        expect((await post(eveKey, "resources/read", { uri: `foxden://files/${fileId}` })).error?.code).toBe(-32002);
      } finally {
        vi.unstubAllGlobals();
        await db.delete(schema.mcpCallEvents).where(orm.inArray(schema.mcpCallEvents.identityRef, [mo, eve]));
        await db.delete(schema.mcpApiKeys).where(orm.inArray(schema.mcpApiKeys.identityId, [mo, eve]));
        await db.delete(schema.appIdentities).where(orm.inArray(schema.appIdentities.identityId, [mo, eve]));
        await db.delete(schema.appGrants).where(orm.inArray(schema.appGrants.identityId, [mo, eve]));
      }
    }, 60_000);

    it("refuses every token once its owner is suspended", async () => {
      const made = await svc.createFile(db, EVE, { fileName: "s.txt", bytes: Buffer.from("s"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const minted = await svc.mintDownloadToken(db, EVE, made.file.id);
      await db.update(schema.identities).set({ status: "suspended" }).where(orm.eq(schema.identities.id, eve));
      try {
        expect((await download.GET(getReq(minted!.token), ctx(minted!.token))).status).toBe(403);
      } finally {
        await db.update(schema.identities).set({ status: "active" }).where(orm.eq(schema.identities.id, eve));
      }
    });
  });

  describe("bytes in the object store", () => {
    let store: typeof import("@/modules/suite-files/store");
    beforeAll(async () => {
      store = await import("@/modules/suite-files/store");
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const onDisk = (id: string) => existsSync(join(process.env.STORAGE_DIR!, store.objectKeyFor(id)));
    const rowOf = async (id: string) => (await db.select().from(schema.suiteFiles).where(orm.eq(schema.suiteFiles.id, id)))[0];

    /** A ready row the way 0040 wrote it: the bytes in the row, no key. */
    async function legacyRow(owner: { identityId: string; orgId: string }, content: string) {
      const bytes = Buffer.from(content);
      const id = newId("fil");
      await db.insert(schema.suiteFiles).values({
        id, orgId: owner.orgId, ownerIdentityId: owner.identityId, fileName: "old.txt", mimeType: "text/plain",
        sizeBytes: bytes.byteLength, sha256: (await import("@/suite-mcp/file-content")).sha256OfBytes(bytes), bytes,
        status: "ready", source: "written", expiresAt: new Date(Date.now() + 60_000),
      });
      return id;
    }

    it("keeps a new file's bytes in the store under its key, and only the key in its row", async () => {
      const made = await svc.createFile(db, MO, { fileName: "s.txt", bytes: Buffer.from("in the store"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const row = await rowOf(made.file.id);
      expect(row).toMatchObject({ status: "ready", bytes: null, objectKey: `suite-files/${made.file.id}` });
      expect(onDisk(made.file.id)).toBe(true);
      expect((await svc.readFile(db, MO, made.file.id, "read"))?.bytes.toString()).toBe("in the store");
    });

    it("a delete removes the object with the row; the purge removes an expired file's object", async () => {
      const a = await svc.createFile(db, MO, { fileName: "a.txt", bytes: Buffer.from("a"), source: "written" });
      const b = await svc.createFile(db, MO, { fileName: "b.txt", bytes: Buffer.from("b"), source: "written" });
      if (!a.ok || !b.ok) throw new Error("create failed");
      expect(await svc.deleteFile(db, MO, a.file.id)).toBe(true);
      expect(onDisk(a.file.id)).toBe(false);
      expect(await rowOf(a.file.id)).toBeUndefined();
      await db.update(schema.suiteFiles).set({ createdAt: new Date(Date.now() - 10_000), expiresAt: new Date(Date.now() - 1_000) }).where(orm.eq(schema.suiteFiles.id, b.file.id));
      await svc.purgeExpiredSuiteFiles(db);
      expect(onDisk(b.file.id)).toBe(false);
      expect(await rowOf(b.file.id)).toBeUndefined();
    });

    it("a delete the store cannot finish is gone to every reader and the quota at once, and the purge finishes it", async () => {
      const made = await svc.createFile(db, ZED, { fileName: "stuck.txt", bytes: Buffer.from("stuck"), source: "written" });
      if (!made.ok) throw new Error("create failed");
      const usedBefore = await svc.orgUsage(db, otherOrg);
      vi.spyOn(store.suiteFileObjects, "deleteObject").mockRejectedValueOnce(new Error("library unreachable"));
      expect(await svc.deleteFile(db, ZED, made.file.id)).toBe(true);
      expect(await rowOf(made.file.id)).toMatchObject({ status: "deleted" });
      expect(onDisk(made.file.id)).toBe(true);
      expect(await svc.readFile(db, ZED, made.file.id, "read")).toBeNull();
      expect(await svc.fileMeta(db, ZED, made.file.id)).toBeNull();
      expect(await svc.mintDownloadToken(db, ZED, made.file.id)).toBeNull();
      expect(await svc.deleteFile(db, ZED, made.file.id)).toBe(false);
      expect(await svc.orgUsage(db, otherOrg)).toBe(usedBefore - 5);
      // Deleted once, audited once: the purge's retry is not a second delete.
      await svc.purgeExpiredSuiteFiles(db);
      expect(onDisk(made.file.id)).toBe(false);
      expect(await rowOf(made.file.id)).toBeUndefined();
      expect((await auditFor(made.file.id)).filter((r) => r.action === "suite_file.deleted")).toHaveLength(1);
    });

    it("a write the store refuses throws and leaves no reservation, so the quota is untouched", async () => {
      const usedBefore = await svc.orgUsage(db, otherOrg);
      vi.spyOn(store.suiteFileObjects, "putObject").mockRejectedValueOnce(new Error("library unreachable"));
      await expect(svc.createFile(db, ZED, { fileName: "lost.txt", bytes: Buffer.from("lost"), source: "written" })).rejects.toThrow("library unreachable");
      expect(await svc.orgUsage(db, otherOrg)).toBe(usedBefore);
      const leftover = await db.select().from(schema.suiteFiles).where(orm.and(orm.eq(schema.suiteFiles.orgId, otherOrg), orm.eq(schema.suiteFiles.fileName, "lost.txt")));
      expect(leftover).toEqual([]);
    });

    it("an upload the store refuses does not spend its URL: the same URL then succeeds", async () => {
      const pending = await svc.createPendingFile(db, MO, { fileName: "flaky.txt" });
      if (!pending.ok) throw new Error("pending failed");
      vi.spyOn(store.suiteFileObjects, "putObject").mockRejectedValueOnce(new Error("library unreachable"));
      await expect(upload.PUT(putReq(pending.token, "first try"), ctx(pending.token))).rejects.toThrow("library unreachable");
      expect(await rowOf(pending.file.id)).toMatchObject({ status: "pending", objectKey: null, sizeBytes: 0 });
      const res = await upload.PUT(putReq(pending.token, "second try"), ctx(pending.token));
      expect(res.status).toBe(201);
      expect((await svc.readFile(db, MO, pending.file.id, "read"))?.bytes.toString()).toBe("second try");
    });

    it("a write whose process died is a pending reservation the purge deletes, object and all", async () => {
      const id = newId("fil");
      const key = store.objectKeyFor(id);
      const expiresAt = new Date(Date.now() - svc.UPLOAD_COMPLETION_GRACE_MS - 1_000);
      await db.insert(schema.suiteFiles).values({
        id, orgId, ownerIdentityId: mo, fileName: "orphan.txt", mimeType: "text/plain", sizeBytes: 6, sha256: "0".repeat(64),
        objectKey: key, status: "pending", source: "written", createdAt: new Date(expiresAt.getTime() - 60_000), expiresAt,
      });
      await store.suiteFileObjects.putObject(key, Buffer.from("orphan"));
      await svc.purgeExpiredSuiteFiles(db);
      expect(onDisk(id)).toBe(false);
      expect(await rowOf(id)).toBeUndefined();
    });

    it("reads a file from before 0041 from its row, and the move puts it in the store and empties the row", async () => {
      const id = await legacyRow(MO, "kept in the row");
      expect((await svc.readFile(db, MO, id, "read"))?.bytes.toString()).toBe("kept in the row");
      const first = await svc.moveLegacySuiteFiles(db);
      expect(first.moved).toBeGreaterThanOrEqual(1);
      expect(await rowOf(id)).toMatchObject({ bytes: null, objectKey: `suite-files/${id}`, status: "ready" });
      expect(onDisk(id)).toBe(true);
      expect((await svc.readFile(db, MO, id, "read"))?.bytes.toString()).toBe("kept in the row");
      const [moved] = await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.action, "suite_file.moved_to_store")).orderBy(orm.desc(schema.auditLog.createdAt)).limit(1);
      expect((moved?.after as { ids: string[] }).ids).toContain(id);
      expect(JSON.stringify(moved)).not.toContain("kept in the row");
      // Nothing left: a second pass moves nothing.
      expect(await svc.moveLegacySuiteFiles(db)).toMatchObject({ moved: 0, left: 0 });
      await db.delete(schema.auditLog).where(orm.eq(schema.auditLog.action, "suite_file.moved_to_store"));
    });

    it("the move takes a key already holding the same bytes as written, and leaves a row whose key holds other bytes", async () => {
      const same = await legacyRow(EVE, "same");
      const other = await legacyRow(EVE, "mine");
      await store.suiteFileObjects.putObject(store.objectKeyFor(same), Buffer.from("same"));
      await store.suiteFileObjects.putObject(store.objectKeyFor(other), Buffer.from("not mine"));
      const result = await svc.moveLegacySuiteFiles(db);
      expect(result.failed).toBe(1);
      expect(result.left).toBe(1);
      expect(await rowOf(same)).toMatchObject({ bytes: null, objectKey: store.objectKeyFor(same) });
      expect((await rowOf(other))?.bytes?.toString()).toBe("mine");
      expect((await svc.readFile(db, EVE, other, "read"))?.bytes.toString()).toBe("mine");
      await db.delete(schema.suiteFiles).where(orm.eq(schema.suiteFiles.id, other));
      await store.suiteFileObjects.deleteObject(store.objectKeyFor(other));
      await db.delete(schema.auditLog).where(orm.eq(schema.auditLog.action, "suite_file.moved_to_store"));
    });

    it("the database refuses a ready file with its bytes in two places, or a key that is not its own", async () => {
      const base = { orgId, ownerIdentityId: mo, fileName: "x", mimeType: "text/plain", sizeBytes: 1, sha256: "0".repeat(64), status: "ready" as const, source: "written" as const, expiresAt: new Date(Date.now() + 60_000) };
      const both = newId("fil");
      await expect(db.insert(schema.suiteFiles).values({ ...base, id: both, bytes: Buffer.from("x"), objectKey: store.objectKeyFor(both) })).rejects.toThrow();
      await expect(db.insert(schema.suiteFiles).values({ ...base, id: newId("fil"), objectKey: store.objectKeyFor(newId("fil")) })).rejects.toThrow();
      await expect(db.insert(schema.suiteFiles).values({ ...base, id: newId("fil"), status: "deleted" })).rejects.toThrow();
    });
  });
});
