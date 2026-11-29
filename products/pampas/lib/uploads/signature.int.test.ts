import { crc32 } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { fileTypeFromBuffer } from "file-type";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { createUploadSession, acceptPart, completeUpload } from "@/lib/uploads/sessions";
import { getObject, objectExists } from "@/lib/storage";

// One page, both admitting types (ruling 17 parity): the signature under test
// plus a plain file_upload control field — proof the widened admission left
// file_upload behaviour untouched.
const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "sig", key: "sig", type: "signature", label: "Sign here", pageId: "p1" },
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

// The uploads-suite 1x1 transparent PNG fixture…
const BASE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

// …with a tEXt metadata chunk spliced in before IEND. Still sniffs image/png,
// but sharp's re-encode drops the chunk — the stored object can never equal
// this input, which is exactly what "re-encoded PNG, metadata stripped" means.
function withTextChunk(png: Buffer): Buffer {
  const type = Buffer.from("tEXt");
  const data = Buffer.from("Comment\0pampas signature fixture", "latin1");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0, 0);
  const iendAt = png.length - 12; // IEND = 4 length + 4 type + 0 data + 4 checksum
  return Buffer.concat([png.subarray(0, iendAt), len, type, data, checksum, png.subarray(iendAt)]);
}
const PNG = withTextChunk(BASE_PNG);

// Bytes that sniff as image/jpeg (JFIF magic, padded out).
const JPEG = (() => {
  const b = Buffer.alloc(512);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).copy(b, 0);
  return b;
})();

async function setup() {
  const { formId } = await importDefinition(def, { key: "sig", name: "Signatures", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "sig", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  // admission requires a draft at least 3 s old — backdate past the gate
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  return { formId, responseId: d.responseId, resumeToken: d.resumeToken };
}

function create(resumeToken: string, over: Partial<{ fieldId: string; name: string; declaredMime: string; size: number }> = {}) {
  return createUploadSession({ resumeToken, fieldId: "sig", name: "signature.png", declaredMime: "image/png", size: PNG.length, ...over });
}

describe("signature upload sessions (ruling 17)", () => {
  beforeEach(resetDb);

  it("completes a signature PNG re-encoded: stored bytes differ from the input but still sniff PNG", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken);
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, PNG)).toEqual({ ok: true, received: PNG.length, nextPart: 1 });

    const done = await completeUpload(c.uploadId, resumeToken);
    if (!done.ok) throw new Error(done.code);
    const stored = await getObject(`files/${responseId}/${c.uploadId}`);
    expect(stored.equals(PNG)).toBe(false); // re-encoded — the tEXt metadata is gone
    expect((await fileTypeFromBuffer(stored))?.mime).toBe("image/png");
    // files.size becomes the served content-length — it must be the STORED object's size
    expect(done).toEqual({ ok: true, fileId: expect.stringMatching(/^fil_/), name: "signature.png", size: stored.length });

    const [f] = await sql`SELECT size, declared_mime, sniffed_mime FROM files WHERE id = ${done.fileId}`;
    expect(Number(f.size)).toBe(stored.length);
    expect(f.declared_mime).toBe("image/png");
    expect(f.sniffed_mime).toBe("image/png");

    // idempotent retry: same file, same stored size
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: true, fileId: done.fileId, name: "signature.png", size: stored.length });
  });

  it("refuses a second concurrent session, but a COMPLETED signature is replaceable (clear-then-re-sign)", async () => {
    const { responseId, resumeToken } = await setup();
    const first = await create(resumeToken);
    if (!first.ok) throw new Error(first.code);
    // the live session fills the signature field's one-file cap
    expect(await create(resumeToken)).toEqual({ ok: false, code: "too_many" });

    // …but a completed, stored file does NOT: the respondent who cleared the
    // pad after Done must be able to sign again within the same draft
    expect(await acceptPart(first.uploadId, resumeToken, 0, PNG)).toMatchObject({ ok: true });
    const firstDone = await completeUpload(first.uploadId, resumeToken);
    if (!firstDone.ok) throw new Error(firstDone.code);
    const second = await create(resumeToken);
    if (!second.ok) throw new Error(second.code);

    // completing the replacement purges the superseded file: row stamped, object gone
    expect(await acceptPart(second.uploadId, resumeToken, 0, PNG)).toMatchObject({ ok: true });
    const secondDone = await completeUpload(second.uploadId, resumeToken);
    if (!secondDone.ok) throw new Error(secondDone.code);
    expect(secondDone.fileId).not.toBe(firstDone.fileId);
    const [old] = await sql`SELECT purged_at FROM files WHERE id = ${firstDone.fileId}`;
    expect(old.purged_at).not.toBeNull();
    expect(await objectExists(`files/${responseId}/${first.uploadId}`)).toBe(false);
    const [fresh] = await sql`SELECT purged_at FROM files WHERE id = ${secondDone.fileId}`;
    expect(fresh.purged_at).toBeNull();
    expect(await objectExists(`files/${responseId}/${second.uploadId}`)).toBe(true);

    // the replacement's idempotent retry purges nothing further
    expect(await completeUpload(second.uploadId, resumeToken)).toEqual({ ok: true, fileId: secondDone.fileId, name: "signature.png", size: secondDone.size });
    expect((await sql`SELECT count(*)::int AS n FROM files WHERE purged_at IS NULL`)[0].n).toBe(1);
  });

  it("enforces the tighter signature admission: declared PNG only, at most 256 KiB", async () => {
    const { resumeToken } = await setup();
    expect(await create(resumeToken, { name: "signature.jpg", declaredMime: "image/jpeg" })).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(await create(resumeToken, { declaredMime: "image/webp" })).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(await create(resumeToken, { size: 262_145 })).toEqual({ ok: false, code: "upload_too_large" });
    expect((await create(resumeToken, { size: 262_144 })).ok).toBe(true); // the cap itself is admitted
  });

  it("destroys session and objects when the declared PNG's content is not a PNG", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { size: JPEG.length });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, JPEG)).toMatchObject({ ok: true });
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect((await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE id = ${c.uploadId}`)[0].n).toBe(0);
    expect((await sql`SELECT count(*)::int AS n FROM files`)[0].n).toBe(0);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(false);
    expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(false);
  });

  it("destroys session and objects when a magic-valid but undecodable PNG hits completion (never a 500)", async () => {
    const { responseId, resumeToken } = await setup();
    // PNG signature + intact IHDR satisfy the sniffer (image/png), but sharp cannot
    // decode the garbage that follows — pre-fix this 500'd the public complete route.
    const corrupt = Buffer.concat([BASE_PNG.subarray(0, 33), Buffer.alloc(256, 0x42)]);
    const c = await create(resumeToken, { size: corrupt.length });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, corrupt)).toMatchObject({ ok: true });
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect((await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE id = ${c.uploadId}`)[0].n).toBe(0);
    expect((await sql`SELECT count(*)::int AS n FROM files`)[0].n).toBe(0);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(false);
    expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(false);
  });

  it("leaves file_upload fields untouched: same PNG stores byte-identical, size stays as declared", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { fieldId: "cv", name: "dot.png" });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, PNG)).toMatchObject({ ok: true });
    const done = await completeUpload(c.uploadId, resumeToken);
    expect(done).toEqual({ ok: true, fileId: expect.stringMatching(/^fil_/), name: "dot.png", size: PNG.length });
    const stored = await getObject(`files/${responseId}/${c.uploadId}`);
    expect(stored.equals(PNG)).toBe(true); // no re-encode outside signature fields
  });
});
