import { beforeEach, describe, expect, it, vi } from "vitest";
import { inflateRawSync } from "node:zlib";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deriveRightsToken } from "@/lib/responses/tokens";
import { putObject } from "@/lib/storage";
import { rightsDelete } from "@/lib/responses/rights";
import { runDelivery } from "@/lib/destinations/deliver";
import * as transport from "@/lib/email/transport";
import { sentMailbox, clearSentMailbox } from "@/lib/email/transport";
import { GET as getRights, DELETE as deleteRightsRoute } from "@/app/api/public/rights/[token]/route";
import { POST as postDownload } from "@/app/api/public/rights/[token]/download/route";

const ORIGIN = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
    { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

let seq = 0;
async function fixture(opts: { destination?: boolean } = {}) {
  const { formId } = await importDefinition(def as never, { key: "rform", name: "Rights Form", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  if (opts.destination) {
    await db.insert(destinations).values({ id: newId("dst"), formId, type: "email_notify", config: { type: "email_notify", to: ["owner@example.com"] } });
  }
  const d = await createDraft({ formKey: "rform", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  const fileId = `fil_test${String(seq++).padStart(11, "0")}`;
  const storageKey = `files/${d.responseId}/${fileId}`;
  await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
            VALUES (${fileId}, ${d.responseId}, 'att', ${storageKey}, 'a.txt', 3, 'text/plain')`;
  await putObject(storageKey, Buffer.from("abc"));
  const r = await submitDraft(d.resumeToken, { answers: { att: [fileId], note: "hello" } } as never, { nowDate: "2026-08-23" });
  if (!r.ok) throw new Error(r.code);
  return { formId, responseId: d.responseId, fileId, storageKey, token: deriveRightsToken(d.responseId) };
}

const viewReq = (token: string) =>
  getRights(new Request(`https://x/api/public/rights/${token}`, { headers: { origin: ORIGIN } }), { params: Promise.resolve({ token }) });
const deleteReq = (token: string) =>
  deleteRightsRoute(new Request(`https://x/api/public/rights/${token}`, { method: "DELETE", headers: { origin: ORIGIN } }), { params: Promise.resolve({ token }) });
const downloadReq = (token: string) =>
  postDownload(new Request(`https://x/api/public/rights/${token}/download`, { method: "POST", headers: { origin: ORIGIN } }), { params: Promise.resolve({ token }) });

/** First local-file entry of a zip buffer (yazl writes sizes up front — no data descriptor for buffers). */
function firstEntry(zip: Buffer): { name: string; content: Buffer } {
  const method = zip.readUInt16LE(8);
  const compressedSize = zip.readUInt32LE(18);
  const nameLen = zip.readUInt16LE(26);
  const extraLen = zip.readUInt16LE(28);
  const name = zip.subarray(30, 30 + nameLen).toString("utf8");
  const raw = zip.subarray(30 + nameLen + extraLen, 30 + nameLen + extraLen + compressedSize);
  return { name, content: method === 8 ? inflateRawSync(raw) : Buffer.from(raw) };
}

/** Every local-file entry name of a zip buffer, in order (same layout assumptions as firstEntry). */
function entryNames(zip: Buffer): string[] {
  const names: string[] = [];
  let off = 0;
  while (off + 30 <= zip.length && zip.readUInt32LE(off) === 0x04034b50) {
    const compressedSize = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const extraLen = zip.readUInt16LE(off + 28);
    names.push(zip.subarray(off + 30, off + 30 + nameLen).toString("utf8"));
    off += 30 + nameLen + extraLen + compressedSize;
  }
  return names;
}

describe("rights view (GET /rights/{token})", () => {
  beforeEach(resetDb);

  it("returns answers in pinned-definition order with a signed url on the servable file", async () => {
    const f = await fixture();
    const res = await viewReq(f.token);
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw);
    expect(body).toMatchObject({ responseId: f.responseId, formName: "Rights Form", versionNumber: 1 });
    expect(body.submittedAt).toBeTruthy();
    // this pinned version never enabled editing → not editable, no edit-surface keys
    expect(body.editable).toBe(false);
    expect(body.definition).toBeUndefined();
    expect(body.values).toBeUndefined();
    expect(body.answers.map((a: { fieldKey: string }) => a.fieldKey)).toEqual(["att", "note"]);
    const att = body.answers[0];
    expect(att.files).toHaveLength(1);
    expect(att.files[0]).toMatchObject({ fileId: f.fileId, name: "a.txt", size: 3, expired: false });
    expect(att.files[0].url).toMatch(new RegExp(`^/api/public/files/${f.fileId}\\?exp=\\d+&sig=`));
    expect(body.answers[1].text).toBe("hello");
    // storage keys never leave the server
    expect(raw).not.toContain("storageKey");
    expect(raw).not.toContain(f.storageKey);
  });

  it("an expired (purged / retention-passed) file shows expired:true with no url", async () => {
    const f = await fixture();
    await sql`UPDATE files SET retention_at = now() - interval '1 day', purged_at = now() WHERE id = ${f.fileId}`;
    const res = await viewReq(f.token);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.answers[0].files[0]).toMatchObject({ name: "a.txt", size: 3, expired: true });
    expect(body.answers[0].files[0].url).toBeUndefined();
  });

  it("an unknown token answers a uniform 404 rights_not_found", async () => {
    await fixture();
    const res = await viewReq(deriveRightsToken("res_bogusbogusbogus"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "rights_not_found" });
  });
});

describe("rights download (POST /rights/{token}/download)", () => {
  beforeEach(resetDb);

  it("bundles response.json (with the pinned definition) and the servable file", async () => {
    const f = await fixture();
    const res = await downloadReq(f.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toContain(`your-answers-${f.responseId}.zip`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const zip = Buffer.from(await res.arrayBuffer());
    expect(zip.subarray(0, 2).toString("latin1")).toBe("PK");
    const entry = firstEntry(zip);
    expect(entry.name).toBe("response.json");
    const manifest = JSON.parse(entry.content.toString("utf8"));
    expect(manifest.form).toEqual({ name: "Rights Form", key: "rform" });
    expect(manifest.versionNumber).toBe(1);
    expect(manifest.submittedAt).toBeTruthy();
    expect(manifest.definition.fields.map((x: { id: string }) => x.id)).toEqual(["att", "note"]);
    const note = manifest.answers.find((a: { key: string }) => a.key === "note");
    expect(note).toMatchObject({ label: "Note", text: "hello", value: "hello" });
    // central-directory name scan is enough for the file entry
    expect(zip.toString("latin1")).toContain("files/att/a.txt");
  });

  it("an expired file stays out of the zip", async () => {
    const f = await fixture();
    await sql`UPDATE files SET retention_at = now() - interval '1 day', purged_at = now() WHERE id = ${f.fileId}`;
    const res = await downloadReq(f.token);
    expect(res.status).toBe(200);
    const zip = Buffer.from(await res.arrayBuffer());
    expect(zip.toString("latin1")).not.toContain("files/att/a.txt");
    expect(firstEntry(zip).name).toBe("response.json");
  });


  it("same-named files on one field get -2, -3 suffixes instead of a duplicate-entry throw", async () => {
    const { formId } = await importDefinition(def as never, { key: "rdupe", name: "Dupe Form", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "rdupe", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
    const ids = ["fil_dupe000000001", "fil_dupe000000002", "fil_dupe000000003"];
    for (const id of ids) {
      const storageKey = `files/${d.responseId}/${id}`;
      await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
                VALUES (${id}, ${d.responseId}, 'att', ${storageKey}, 'report.txt', 3, 'text/plain')`;
      await putObject(storageKey, Buffer.from("abc"));
    }
    const r = await submitDraft(d.resumeToken, { answers: { att: ids, note: "hi" } } as never, { nowDate: "2026-08-23" });
    if (!r.ok) throw new Error(r.code);

    const res = await downloadReq(deriveRightsToken(d.responseId));
    expect(res.status).toBe(200);
    const zip = Buffer.from(await res.arrayBuffer());
    expect(entryNames(zip)).toEqual([
      "response.json",
      "files/att/report.txt",
      "files/att/report-2.txt",
      "files/att/report-3.txt",
    ]);
  });

  it("an unknown token answers 404 rights_not_found", async () => {
    await fixture();
    const res = await downloadReq(deriveRightsToken("res_bogusbogusbogus"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "rights_not_found" });
  });
});

describe("rights delete (DELETE /rights/{token})", () => {
  beforeEach(resetDb);

  it("tombstones: deletedAt + respondent audit + pending deliveries cancelled, idempotently, with NO ledger row", async () => {
    const f = await fixture({ destination: true });
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId}`)[0].status).toBe("pending");

    const res = await deleteReq(f.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });

    const [row] = await sql`SELECT deleted_at FROM responses WHERE id = ${f.responseId}`;
    expect(row.deleted_at).not.toBeNull();
    const audits = await sql`SELECT actor_type, action, target_type, target_id, meta FROM audit_events WHERE action = 'response.delete'`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_type: "respondent", target_type: "response", target_id: f.responseId });
    expect(audits[0].meta).toEqual({ formId: f.formId });
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId}`)[0].status).toBe("cancelled");
    // tombstone is restorable — the ledger records only the hard delete (Task 10)
    expect((await sql`SELECT count(*)::int AS n FROM deletion_ledger`)[0].n).toBe(0);

    // repeat: still 200 { deleted: true }, alreadyDeleted flagged, no second audit row
    const again = await rightsDelete(f.token, new Request("https://x"));
    expect(again).toEqual({ ok: true, alreadyDeleted: true });
    const res2 = await deleteReq(f.token);
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({ deleted: true });
    expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'response.delete'`)[0].n).toBe(1);
  });

  it("a spam-flagged response's delete still cancels pending deliveries but emits NO response.deleted (§9)", async () => {
    const f = await fixture({ destination: true });
    await db.insert(destinations).values({
      id: newId("dst"),
      formId: f.formId,
      type: "webhook",
      config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.edited", "response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
    });
    // flagged-at-submit state (§9), set directly — the flag alone drives exclusion
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${f.responseId}`;

    const res = await deleteReq(f.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    // the cancel stays unconditional — the pre-existing pending delivery still dies
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId} AND event = 'response.submitted'`)[0].status).toBe("cancelled");
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'response.deleted'`)[0].n).toBe(0);
  });

  it("an unknown token answers 404; view and download after delete answer 410 response_deleted", async () => {
    const f = await fixture();
    const missing = await deleteReq(deriveRightsToken("res_bogusbogusbogus"));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ code: "rights_not_found" });

    await deleteReq(f.token);
    const view = await viewReq(f.token);
    expect(view.status).toBe(410);
    expect(await view.json()).toEqual({ code: "response_deleted" });
    const dl = await downloadReq(f.token);
    expect(dl.status).toBe(410);
    expect(await dl.json()).toEqual({ code: "response_deleted" });
  });
});

describe("runDelivery on a deleted response", () => {
  beforeEach(async () => {
    await resetDb();
    clearSentMailbox();
  });

  it("never calls the destination and terminally skips the delivery", async () => {
    const f = await fixture({ destination: true });
    // deleted out-of-band (no rightsDelete — its cancel would mask the guard): the pending delivery survives
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${f.responseId}`;
    const [{ id: deliveryId }] = await sql`SELECT id FROM deliveries WHERE response_id = ${f.responseId}`;

    const spy = vi.spyOn(transport, "sendMail");
    await runDelivery(deliveryId as string);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(sentMailbox).toHaveLength(0);

    const [delivery] = await sql`SELECT status, last_error FROM deliveries WHERE id = ${deliveryId}`;
    expect(delivery.status).toBe("cancelled");
    expect(delivery.last_error).toBe("response deleted");
    expect((await sql`SELECT count(*)::int AS n FROM delivery_attempts`)[0].n).toBe(0);
  });
});
