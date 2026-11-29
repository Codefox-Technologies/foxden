import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { createUploadSession, acceptPart, completeUpload } from "@/lib/uploads/sessions";
import { PART_BYTES } from "@/lib/uploads/quotas";
import { addRecipients, deleteRecipient, listRecipients } from "@/lib/recipients/service";
import { objectExists, objectSize } from "@/lib/storage";
import { POST as postUpload, OPTIONS as optionsUpload } from "@/app/api/public/uploads/route";
import { PUT as putPart } from "@/app/api/public/uploads/[id]/parts/[n]/route";
import { DELETE as deleteUploadRoute } from "@/app/api/public/uploads/[id]/route";
import { POST as postComplete } from "@/app/api/public/uploads/[id]/complete/route";

// readObjectHead runs after the object is assembled and just before complete's final transaction: the one place a test
// can let something else happen in that window. A pass-through unless a test sets the hook.
const hook = vi.hoisted(() => ({ beforeHead: null as null | (() => Promise<void>) }));
vi.mock("@/lib/storage", async (original) => {
  const real = await original<typeof import("@/lib/storage")>();
  return {
    ...real,
    readObjectHead: async (...args: Parameters<typeof real.readObjectHead>) => {
      await hook.beforeHead?.();
      return real.readObjectHead(...args);
    },
  };
});

const MB = 1024 * 1024;

// One page, one visible file field (6 MB cap, 3 files), one logic-hidden file
// field, one statement — enough to exercise the whole admission matrix.
const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1", validation: { maxFileBytes: 6 * MB, maxFiles: 3 } },
    { id: "hidden_doc", key: "hidden_doc", type: "file_upload", label: "Hidden", pageId: "p1", hiddenByDefault: true },
    { id: "note", key: "note", type: "statement", label: "Just a note", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

// A real 1x1 transparent PNG — magic bytes sniff as image/png.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

async function setup() {
  const { formId } = await importDefinition(def, { key: "up", name: "Uploads", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "up", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  // admission requires a draft at least 3 s old — backdate past the gate
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  return { formId, responseId: d.responseId, resumeToken: d.resumeToken };
}

function create(resumeToken: string, over: Partial<{ fieldId: string; name: string; declaredMime: string; size: number }> = {}) {
  return createUploadSession({ resumeToken, fieldId: "cv", name: "notes.txt", declaredMime: "text/plain", size: PART_BYTES + 1024, ...over });
}

describe("upload sessions", () => {
  beforeEach(resetDb);

  it("uploads a two-part text file, completes idempotently, and cleans up parts", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken);
    if (!c.ok) throw new Error(c.code);
    expect(c.uploadId).toMatch(/^ups_/);
    expect(c.partSize).toBe(PART_BYTES);
    const ttl = Date.parse(c.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(23 * 3600 * 1000);
    expect(ttl).toBeLessThan(25 * 3600 * 1000);

    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61))).toEqual({ ok: true, received: PART_BYTES, nextPart: 1 });
    expect(await acceptPart(c.uploadId, resumeToken, 1, Buffer.alloc(1024, 0x62))).toEqual({ ok: true, received: PART_BYTES + 1024, nextPart: 2 });

    const done = await completeUpload(c.uploadId, resumeToken);
    expect(done).toEqual({ ok: true, fileId: expect.stringMatching(/^fil_/), name: "notes.txt", size: PART_BYTES + 1024 });
    if (!done.ok) return;

    const [f] = await sql`SELECT storage_key, name, size, declared_mime, sniffed_mime, scan_status, retention_at FROM files WHERE id = ${done.fileId}`;
    expect(f.storage_key).toBe(`files/${responseId}/${c.uploadId}`); // opaque ids only, never the filename
    expect(f.name).toBe("notes.txt");
    expect(Number(f.size)).toBe(PART_BYTES + 1024);
    expect(f.declared_mime).toBe("text/plain");
    expect(f.sniffed_mime).toBeNull(); // text sniffs nothing
    expect(f.scan_status).toBe("skipped");
    expect(f.retention_at).toBeNull();

    expect(await objectSize(`files/${responseId}/${c.uploadId}`)).toBe(PART_BYTES + 1024);
    expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(false);
    expect(await objectExists(`uploads/${c.uploadId}/part-1`)).toBe(false);

    // retried complete returns the same fileId; a completed session refuses parts
    const again = await completeUpload(c.uploadId, resumeToken);
    expect(again).toEqual({ ok: true, fileId: done.fileId, name: "notes.txt", size: PART_BYTES + 1024 });
    expect(await acceptPart(c.uploadId, resumeToken, 2, Buffer.alloc(1, 0x61))).toEqual({ ok: false, code: "upload_completed" });

    // text/plain sniffs nothing -> no image processing job
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'file.process'`)[0].n).toBe(0);
  });

  it("sniffs an image and enqueues file.process exactly once", async () => {
    const { resumeToken } = await setup();
    const c = await create(resumeToken, { name: "dot.png", declaredMime: "image/png", size: PNG.length });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, PNG)).toEqual({ ok: true, received: PNG.length, nextPart: 1 });
    const done = await completeUpload(c.uploadId, resumeToken);
    if (!done.ok) throw new Error(done.code);
    const [f] = await sql`SELECT sniffed_mime FROM files WHERE id = ${done.fileId}`;
    expect(f.sniffed_mime).toBe("image/png");
    await completeUpload(c.uploadId, resumeToken); // retry must not enqueue twice
    const jobs = await sql`SELECT payload, idempotency_key, max_attempts FROM job_outbox WHERE kind = 'file.process'`;
    expect(jobs.length).toBe(1);
    expect(jobs[0].payload).toEqual({ fileId: done.fileId });
    expect(jobs[0].idempotency_key).toBe(`file.process:${done.fileId}`);
    expect(jobs[0].max_attempts).toBe(3);
  });

  it("accepts a legacy Office file whose cfb sniff differs from the declared mime (container family)", async () => {
    // regression: .doc sniffs as application/x-cfb while browsers declare application/msword
    const doc = Buffer.alloc(1024);
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(doc, 0);
    const { resumeToken } = await setup();
    const c = await create(resumeToken, { name: "old.doc", declaredMime: "application/msword", size: doc.length });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, doc)).toMatchObject({ ok: true });
    const done = await completeUpload(c.uploadId, resumeToken);
    expect(done).toMatchObject({ ok: true, name: "old.doc", size: doc.length });
    if (!done.ok) return;
    const [f] = await sql`SELECT sniffed_mime FROM files WHERE id = ${done.fileId}`;
    expect(f.sniffed_mime).toBe("application/x-cfb");
  });

  it("refuses tampered create requests with the exact admission code", async () => {
    const { resumeToken } = await setup();
    expect(await create("nope")).toEqual({ ok: false, code: "draft_not_found" });
    expect(await create(resumeToken, { fieldId: "zz" })).toEqual({ ok: false, code: "upload_field_invalid" });
    expect(await create(resumeToken, { fieldId: "note" })).toEqual({ ok: false, code: "upload_field_invalid" });
    expect(await create(resumeToken, { fieldId: "hidden_doc" })).toEqual({ ok: false, code: "upload_field_invalid" });
    expect(await create(resumeToken, { name: "logo.svg", declaredMime: "image/svg+xml" })).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect(await create(resumeToken, { size: 0 })).toEqual({ ok: false, code: "upload_too_large" });
    expect(await create(resumeToken, { size: 7 * MB })).toEqual({ ok: false, code: "upload_too_large" }); // over the field's 6 MB cap

    // a draft younger than 3 s is refused
    const young = await createDraft({ formKey: "up", hidden: {}, utm: {} });
    if ("error" in young) throw new Error(young.error);
    expect(await create(young.resumeToken)).toEqual({ ok: false, code: "upload_too_early" });

    // closing uploads on the pinned version wins over later checks
    await sql`UPDATE form_versions SET uploads_closed_at = now()`;
    expect(await create(resumeToken)).toEqual({ ok: false, code: "uploads_closed" });
    await sql`UPDATE form_versions SET uploads_closed_at = NULL`;

    await sql`UPDATE responses SET status = 'submitted'`;
    expect(await create(resumeToken)).toEqual({ ok: false, code: "already_submitted" });
  });

  it("refuses uploads into the draft of a withdrawn invitation", async () => {
    const { formId, responseId, resumeToken } = await setup();
    const actor = { type: "user", id: "usr_test" } as const;
    await addRecipients(formId, actor, [{ email: "anna@client.com" }], { authMode: "link", singleUse: false });
    const [rcp] = await listRecipients(formId);
    await sql`UPDATE responses SET recipient_id = ${rcp.id} WHERE id = ${responseId}`;
    const s = await create(resumeToken);
    if (!s.ok) throw new Error(s.code);
    await deleteRecipient(formId, actor, rcp.id);
    expect(await create(resumeToken)).toMatchObject({ ok: false, code: "recipient_withdrawn" });
    expect(await acceptPart(s.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES))).toMatchObject({ ok: false, code: "recipient_withdrawn" });
    expect(await completeUpload(s.uploadId, resumeToken)).toMatchObject({ ok: false, code: "recipient_withdrawn" });
  });

  it("counts stored files plus live sessions against maxFiles", async () => {
    const { resumeToken } = await setup();
    expect((await create(resumeToken)).ok).toBe(true);
    expect((await create(resumeToken)).ok).toBe(true);
    expect((await create(resumeToken)).ok).toBe(true);
    expect(await create(resumeToken)).toEqual({ ok: false, code: "too_many" });
  });

  it("counts unpurged files AND open sessions against the per-draft quota, stamping the captcha slot on breach", async () => {
    const { formId, responseId, resumeToken } = await setup();
    await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
              VALUES ('fil_bigfixture00000', ${responseId}, 'cv', ${`files/${responseId}/fixture`}, 'big.bin', ${97 * MB}, 'application/zip')`;
    expect((await create(resumeToken, { size: 2 * MB })).ok).toBe(true); // 97 + 2 = 99 MB, still under 100
    expect(await create(resumeToken, { size: 2 * MB })).toEqual({ ok: false, code: "upload_quota" }); // 97 + 2 + 2 > 100 MB
    const [f] = await sql`SELECT captcha_tripped_at FROM forms WHERE id = ${formId}`;
    expect(f.captcha_tripped_at).not.toBeNull();
  });

  it("sums every draft on the form for the form-wide quota", async () => {
    const { resumeToken } = await setup();
    for (let i = 0; i < 2; i++) {
      const other = await createDraft({ formKey: "up", hidden: {}, utm: {} });
      if ("error" in other) throw new Error(other.error);
      await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
                VALUES (${`fil_formfixture0000${i}`}, ${other.responseId}, 'cv', ${`files/${other.responseId}/fixture`}, 'big.bin', 1100000000, 'application/zip')`;
    }
    // this draft holds nothing (per-draft quota fine), but the form's drafts sum past 2 GiB
    expect(await create(resumeToken, { size: 1 * MB })).toEqual({ ok: false, code: "upload_quota" });
  });

  it("does not let sessions that send nothing fill the form-wide quota for other respondents", async () => {
    const { formId, resumeToken } = await setup();
    // the form's other drafts already store all but 20 MB of the 2 GiB
    const filler = await createDraft({ formKey: "up", hidden: {}, utm: {} });
    if ("error" in filler) throw new Error(filler.error);
    await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
              VALUES ('fil_formfiller00000', ${filler.responseId}, 'cv', ${`files/${filler.responseId}/fixture`}, 'big.bin', ${2 * 1024 * MB - 20 * MB}, 'application/zip')`;
    // two hostile drafts declare 36 MB between them and send no byte
    for (let i = 0; i < 2; i++) {
      const hostile = await createDraft({ formKey: "up", hidden: {}, utm: {} });
      if ("error" in hostile) throw new Error(hostile.error);
      await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${hostile.responseId}`;
      for (let j = 0; j < 3; j++) expect((await create(hostile.resumeToken, { size: 6 * MB })).ok).toBe(true);
    }
    // a real respondent still gets in and finishes
    const c = await create(resumeToken, { size: 1024 });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(1024, 0x61))).toMatchObject({ ok: true });
    expect(await completeUpload(c.uploadId, resumeToken)).toMatchObject({ ok: true });
    const [f] = await sql`SELECT captcha_tripped_at FROM forms WHERE id = ${formId}`;
    expect(f.captcha_tripped_at).toBeNull();
  });

  it("holds the form-wide quota on received bytes as each part lands", async () => {
    const { formId, resumeToken } = await setup();
    const filler = await createDraft({ formKey: "up", hidden: {}, utm: {} });
    if ("error" in filler) throw new Error(filler.error);
    await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
              VALUES ('fil_formfiller00000', ${filler.responseId}, 'cv', ${`files/${filler.responseId}/fixture`}, 'big.bin', ${2 * 1024 * MB - 6 * MB}, 'application/zip')`;
    const other = await createDraft({ formKey: "up", hidden: {}, utm: {} });
    if ("error" in other) throw new Error(other.error);
    await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${other.responseId}`;
    // both admitted: 6 MB is left and neither has sent anything yet
    const a = await create(resumeToken);
    const b = await create(other.resumeToken);
    if (!a.ok || !b.ok) throw new Error("admission refused");
    expect(await acceptPart(a.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61))).toMatchObject({ ok: true });
    // a's 4 MB arrived, so b's 4 MB part would pass 2 GiB: refused and not counted
    expect(await acceptPart(b.uploadId, other.resumeToken, 0, Buffer.alloc(PART_BYTES, 0x62))).toEqual({ ok: false, code: "upload_quota" });
    const [s] = await sql`SELECT received_bytes, next_part FROM upload_sessions WHERE id = ${b.uploadId}`;
    expect([s.received_bytes, s.next_part]).toEqual([0, 0]);
    const [f] = await sql`SELECT captcha_tripped_at FROM forms WHERE id = ${formId}`;
    expect(f.captcha_tripped_at).not.toBeNull();
    // the session that got its bytes in still finishes
    expect(await acceptPart(a.uploadId, resumeToken, 1, Buffer.alloc(1024, 0x63))).toMatchObject({ ok: true });
    expect(await completeUpload(a.uploadId, resumeToken)).toMatchObject({ ok: true });
  });

  it("enforces the parts protocol: order, sizes, idempotent retries, uniform not-found", async () => {
    const { resumeToken } = await setup();
    const c = await create(resumeToken);
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 1, Buffer.alloc(PART_BYTES, 0x61))).toEqual({ ok: false, code: "upload_part_out_of_order" });
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(1024, 0x61))).toEqual({ ok: false, code: "upload_part_size" }); // non-final part must be exactly PART_BYTES
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES + 1, 0x61))).toEqual({ ok: false, code: "upload_part_size" });
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61))).toEqual({ ok: true, received: PART_BYTES, nextPart: 1 });
    // retry of an acknowledged part changes nothing
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61))).toEqual({ ok: true, received: PART_BYTES, nextPart: 1 });
    // wrong token and unknown id are indistinguishable
    expect(await acceptPart(c.uploadId, "wrong-token", 1, Buffer.alloc(1024))).toEqual({ ok: false, code: "upload_not_found" });
    expect(await acceptPart("ups_doesnotexist00", resumeToken, 0, Buffer.alloc(1024))).toEqual({ ok: false, code: "upload_not_found" });

    // a part that would overshoot the declared size is too large
    const tiny = await create(resumeToken, { size: 1024 });
    if (!tiny.ok) throw new Error(tiny.code);
    expect(await acceptPart(tiny.uploadId, resumeToken, 0, Buffer.alloc(2048, 0x61))).toEqual({ ok: false, code: "upload_too_large" });

    // expiry
    await sql`UPDATE upload_sessions SET expires_at = now() - interval '1 second' WHERE id = ${tiny.uploadId}`;
    expect(await acceptPart(tiny.uploadId, resumeToken, 0, Buffer.alloc(1024, 0x61))).toEqual({ ok: false, code: "upload_expired" });
  });

  it("refuses to complete before every declared byte arrived", async () => {
    const { resumeToken } = await setup();
    const c = await create(resumeToken);
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61))).toMatchObject({ ok: true });
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "upload_incomplete" });
    expect(await completeUpload(c.uploadId, "wrong-token")).toEqual({ ok: false, code: "upload_not_found" });
  });

  it("refuses to complete once the session expired — the sweep may already be reclaiming its objects", async () => {
    const { resumeToken } = await setup();
    const c = await create(resumeToken, { size: 5 });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.from("hello"))).toMatchObject({ ok: true });
    await sql`UPDATE upload_sessions SET expires_at = now() - interval '1 second' WHERE id = ${c.uploadId}`;
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "upload_expired" });
    expect((await sql`SELECT count(*)::int AS n FROM files`)[0].n).toBe(0);
  });

  it("refuses part and complete once the response is submitted — no ghost file row", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { size: 5 });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, Buffer.from("hello"))).toMatchObject({ ok: true });
    await sql`UPDATE responses SET status = 'submitted'`;

    // over HTTP the guard is the status table's 409 with a bare body
    const done = await postComplete(new Request(`https://x/api/public/uploads/${c.uploadId}/complete`, {
      method: "POST",
      headers: { origin: process.env.BASE_URL!, "x-pampas-upload-token": resumeToken, "x-forwarded-for": "203.0.113.9" },
    }), { params: Promise.resolve({ id: c.uploadId }) });
    expect(done.status).toBe(409);
    expect(await done.json()).toEqual({ code: "already_submitted" });

    // no ghost lands on the submitted response: no files row, no assembled
    // object; the session stays for the hourly sweep (no new cleanup path)
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "already_submitted" });
    expect((await sql`SELECT count(*)::int AS n FROM files`)[0].n).toBe(0);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE id = ${c.uploadId}`)[0].n).toBe(1);

    // a late part is refused the same way
    expect(await acceptPart(c.uploadId, resumeToken, 1, Buffer.alloc(1, 0x61))).toEqual({ ok: false, code: "already_submitted" });
  });

  it("destroys the session and every object when the sniffed mime contradicts the declared one", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { name: "cv.pdf", declaredMime: "application/pdf", size: PNG.length });
    if (!c.ok) throw new Error(c.code);
    expect(await acceptPart(c.uploadId, resumeToken, 0, PNG)).toMatchObject({ ok: true });
    expect(await completeUpload(c.uploadId, resumeToken)).toEqual({ ok: false, code: "upload_type_mismatch" });
    expect((await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE id = ${c.uploadId}`)[0].n).toBe(0);
    expect((await sql`SELECT count(*)::int AS n FROM files`)[0].n).toBe(0);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(false);
    expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(false);
  });
});

describe("upload routes", () => {
  beforeEach(resetDb);
  const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value
  const hdr = (tok: string, ip: string) => ({ origin: ORIGIN, "x-pampas-upload-token": tok, "x-forwarded-for": ip });

  it("drives create -> part -> complete over HTTP with the header token", async () => {
    const { resumeToken } = await setup();
    const created = await postUpload(new Request("https://x/api/public/uploads", {
      method: "POST",
      headers: { ...hdr(resumeToken, "203.0.113.1"), "content-type": "application/json" },
      body: JSON.stringify({ fieldId: "cv", name: "hello.txt", type: "text/plain", size: 5 }),
    }));
    expect(created.status).toBe(201);
    const { uploadId, partSize, expiresAt } = await created.json();
    expect(uploadId).toMatch(/^ups_/);
    expect(partSize).toBe(PART_BYTES);
    expect(typeof expiresAt).toBe("string");

    const part = await putPart(new Request(`https://x/api/public/uploads/${uploadId}/parts/0`, {
      method: "PUT",
      headers: { ...hdr(resumeToken, "203.0.113.1"), "content-type": "application/octet-stream" },
      body: Buffer.from("hello"),
    }), { params: Promise.resolve({ id: uploadId, n: "0" }) });
    expect(part.status).toBe(200);
    expect(await part.json()).toEqual({ received: 5, nextPart: 1 });

    const done = await postComplete(new Request(`https://x/api/public/uploads/${uploadId}/complete`, {
      method: "POST", headers: hdr(resumeToken, "203.0.113.1"),
    }), { params: Promise.resolve({ id: uploadId }) });
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ fileId: expect.stringMatching(/^fil_/), name: "hello.txt", size: 5 });
  });

  it("maps admission errors to the status table and keeps error bodies bare", async () => {
    await setup();
    const young = await createDraft({ formKey: "up", hidden: {}, utm: {} });
    if ("error" in young) throw new Error(young.error);
    const early = await postUpload(new Request("https://x/api/public/uploads", {
      method: "POST",
      headers: { ...hdr(young.resumeToken, "203.0.113.2"), "content-type": "application/json" },
      body: JSON.stringify({ fieldId: "cv", name: "hello.txt", type: "text/plain", size: 5 }),
    }));
    expect(early.status).toBe(425);
    expect(await early.json()).toEqual({ code: "upload_too_early" });

    // unknown session: uniform 404, no names or keys echoed
    const nf = await postComplete(new Request("https://x/api/public/uploads/ups_zzzzzzzzzzzz/complete", {
      method: "POST", headers: hdr(young.resumeToken, "203.0.113.2"),
    }), { params: Promise.resolve({ id: "ups_zzzzzzzzzzzz" }) });
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ code: "upload_not_found" });
  });

  it("guards the part route: origin, content type and index range", async () => {
    const { resumeToken } = await setup();
    const evil = await postUpload(new Request("https://x/api/public/uploads", {
      method: "POST",
      headers: { origin: "https://evil.example", "x-pampas-upload-token": resumeToken, "content-type": "application/json", "x-forwarded-for": "203.0.113.3" },
      body: JSON.stringify({ fieldId: "cv", name: "hello.txt", type: "text/plain", size: 5 }),
    }));
    expect(evil.status).toBe(403);

    const badCt = await putPart(new Request("https://x/api/public/uploads/ups_x/parts/0", {
      method: "PUT",
      headers: { ...hdr(resumeToken, "203.0.113.3"), "content-type": "text/plain" },
      body: "hi",
    }), { params: Promise.resolve({ id: "ups_x", n: "0" }) });
    expect(badCt.status).toBe(400);
    expect((await badCt.json()).code).toBe("bad_content_type");

    for (const n of ["5000", "abc", "-1"]) {
      const bad = await putPart(new Request(`https://x/api/public/uploads/ups_x/parts/${n}`, {
        method: "PUT",
        headers: { ...hdr(resumeToken, "203.0.113.3"), "content-type": "application/octet-stream" },
        body: Buffer.from("hi"),
      }), { params: Promise.resolve({ id: "ups_x", n }) });
      expect(bad.status).toBe(400);
      expect((await bad.json()).code).toBe("upload_part_size");
    }
  });

  it("stops reading a part with no stated length once it passes the part size", async () => {
    const { resumeToken } = await setup();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) { pulled += 1; c.enqueue(new Uint8Array(1024 * 1024)); }, // endless
    });
    const res = await putPart(new Request("https://x/api/public/uploads/ups_x/parts/0", {
      method: "PUT",
      headers: { ...hdr(resumeToken, "203.0.113.3"), "content-type": "application/octet-stream" },
      body, duplex: "half",
    } as RequestInit), { params: Promise.resolve({ id: "ups_x", n: "0" }) });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("upload_part_size");
    expect(pulled * 1024 * 1024).toBeLessThanOrEqual(PART_BYTES + 4 * 1024 * 1024); // stopped near the cap
  });

  it("parallel admissions cannot pass the per-field file count", async () => {
    const { responseId, resumeToken } = await setup();
    const results = await Promise.all(Array.from({ length: 6 }, () => create(resumeToken, { size: 1024 })));
    expect(results.filter((r) => r.ok)).toHaveLength(3); // cv's maxFiles
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.code)).toEqual(["too_many", "too_many", "too_many"]);
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE response_id = ${responseId}`;
    expect(n).toBe(3);
  });

  describe("respondent removal (DELETE /uploads/[id])", () => {
    const del = (id: string, tok: string, ip = "203.0.113.30") =>
      deleteUploadRoute(new Request(`https://x/api/public/uploads/${id}`, { method: "DELETE", headers: hdr(tok, ip) }), { params: Promise.resolve({ id }) });
    async function uploaded(tok: string, name = "a.txt") {
      const c = await create(tok, { name, size: 5 });
      if (!c.ok) throw new Error(c.code);
      await acceptPart(c.uploadId, tok, 0, Buffer.from("hello"));
      const done = await completeUpload(c.uploadId, tok);
      if (!done.ok) throw new Error(done.code);
      return { uploadId: c.uploadId, fileId: done.fileId };
    }

    it("frees a maxFiles slot: fill to the cap, remove one, upload another", async () => {
      const { responseId, resumeToken } = await setup();
      const a = await uploaded(resumeToken, "a.txt");
      await uploaded(resumeToken, "b.txt");
      await uploaded(resumeToken, "c.txt");
      expect(await create(resumeToken, { size: 5 })).toEqual({ ok: false, code: "too_many" });

      const res = await del(a.fileId, resumeToken);
      expect(res.status).toBe(204);
      // the bytes are released and the row leaves a ledger entry
      expect(await objectExists(`files/${responseId}/${a.uploadId}`)).toBe(false);
      expect((await sql`SELECT count(*)::int AS n FROM files WHERE response_id = ${responseId}`)[0].n).toBe(2);
      expect((await sql`SELECT count(*)::int AS n FROM deletion_ledger WHERE target_id = ${a.fileId}`)[0].n).toBe(1);
      expect((await create(resumeToken, { size: 5 })).ok).toBe(true);
    });

    it("aborts a live session by its upload id, deleting its parts", async () => {
      const { resumeToken } = await setup();
      const c = await create(resumeToken);
      if (!c.ok) throw new Error(c.code);
      await acceptPart(c.uploadId, resumeToken, 0, Buffer.alloc(PART_BYTES, 0x61));
      expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(true);
      expect((await del(c.uploadId, resumeToken)).status).toBe(204);
      expect(await objectExists(`uploads/${c.uploadId}/part-0`)).toBe(false);
      expect((await sql`SELECT count(*)::int AS n FROM upload_sessions WHERE id = ${c.uploadId}`)[0].n).toBe(0);
      // a removed id is gone: a repeat is the uniform not-found
      expect((await del(c.uploadId, resumeToken)).status).toBe(404);
    });

    it("refuses another draft's upload with the uniform not-found and leaves it intact", async () => {
      const { responseId, resumeToken } = await setup();
      const mine = await uploaded(resumeToken);
      const other = await createDraft({ formKey: "up", hidden: {}, utm: {} });
      if ("error" in other) throw new Error(other.error);
      for (const id of [mine.fileId, mine.uploadId]) {
        const res = await del(id, other.resumeToken);
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ code: "upload_not_found" });
      }
      expect((await del(mine.fileId, "wrong-token")).status).toBe(404);
      expect((await sql`SELECT count(*)::int AS n FROM files WHERE response_id = ${responseId}`)[0].n).toBe(1);
      expect(await objectExists(`files/${responseId}/${mine.uploadId}`)).toBe(true);
    });

    it("refuses once the response is submitted and keeps the file", async () => {
      const { responseId, resumeToken } = await setup();
      const mine = await uploaded(resumeToken);
      await sql`UPDATE responses SET status = 'submitted'`;
      for (const id of [mine.fileId, mine.uploadId]) {
        const res = await del(id, resumeToken);
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ code: "already_submitted" });
      }
      expect((await sql`SELECT count(*)::int AS n FROM files WHERE response_id = ${responseId} AND purged_at IS NULL`)[0].n).toBe(1);
      expect(await objectExists(`files/${responseId}/${mine.uploadId}`)).toBe(true);
    });

    it("enforces the origin allowlist", async () => {
      const { resumeToken } = await setup();
      const mine = await uploaded(resumeToken);
      const res = await deleteUploadRoute(new Request(`https://x/api/public/uploads/${mine.fileId}`, {
        method: "DELETE", headers: { origin: "https://evil.example", "x-pampas-upload-token": resumeToken },
      }), { params: Promise.resolve({ id: mine.fileId }) });
      expect(res.status).toBe(403);
    });
  });

  it("answers the create preflight by reflecting the origin (the token header never rides a preflight)", async () => {
    const res = await optionsUpload(new Request("https://x/api/public/uploads", { method: "OPTIONS", headers: { origin: "https://embed.example" } }));
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://embed.example");
    expect(res.headers.get("access-control-allow-headers")).toContain("x-pampas-upload-token");
  });
});

describe("complete racing the submit", () => {
  beforeEach(resetDb);

  // complete checks that the response is a draft first, then assembles and sniffs the object (slow), and only then
  // writes the file row. A submit that commits in between has already purged unreferenced files and stamped retention,
  // so a row written afterwards is a ghost nothing references and no sweep purges.
  it("a submit landing while the file is being assembled leaves no file row and no stored object", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { name: "dot.png", declaredMime: "image/png", size: PNG.length });
    if (!c.ok) throw new Error(c.code);
    await acceptPart(c.uploadId, resumeToken, 0, PNG);

    hook.beforeHead = async () => {
      await sql`UPDATE responses SET status = 'submitted', submitted_at = now() WHERE id = ${responseId}`;
    };
    let result;
    try {
      result = await completeUpload(c.uploadId, resumeToken);
    } finally {
      hook.beforeHead = null;
    }

    expect(result).toEqual({ ok: false, code: "already_submitted" });
    expect((await sql`SELECT count(*)::int AS n FROM files WHERE response_id = ${responseId}`)[0].n).toBe(0);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(false);
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'file.process'`)[0].n).toBe(0);
  });

  it("a retried complete that finds its file row already there keeps the object when the response has since been submitted", async () => {
    const { responseId, resumeToken } = await setup();
    const c = await create(resumeToken, { name: "dot.png", declaredMime: "image/png", size: PNG.length });
    if (!c.ok) throw new Error(c.code);
    await acceptPart(c.uploadId, resumeToken, 0, PNG);
    const first = await completeUpload(c.uploadId, resumeToken);
    if (!first.ok) throw new Error(first.code);

    // The first complete committed; the response is submitted during a retry's assembly step.
    hook.beforeHead = async () => {
      await sql`UPDATE responses SET status = 'submitted', submitted_at = now() WHERE id = ${responseId}`;
    };
    try {
      await completeUpload(c.uploadId, resumeToken);
    } finally {
      hook.beforeHead = null;
    }

    // The row the first complete wrote is referenced: its bytes must not be removed.
    expect((await sql`SELECT count(*)::int AS n FROM files WHERE id = ${first.fileId}`)[0].n).toBe(1);
    expect(await objectExists(`files/${responseId}/${c.uploadId}`)).toBe(true);
  });
});
