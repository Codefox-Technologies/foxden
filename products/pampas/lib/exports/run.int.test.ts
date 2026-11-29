import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { rightsDelete } from "@/lib/responses/rights";
import { submitDraft } from "@/lib/responses/submit";
import { db, sql } from "@/lib/db/client";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import { getObject, putObject } from "@/lib/storage";
import { ID_CHUNK, enqueueCsvExport, runCsvExport } from "./run";
import contact from "../../templates/contact.json";

// registerAllHandlers() (the real worker-boot wiring) so this test exercises
// the actual registration point, same convention as
// lib/destinations/email-notify.int.test.ts.
describe("csv export job", () => {
  beforeEach(async () => {
    await resetDb();
    registerAllHandlers();
  });

  it("exports submitted/edited responses, test rows marked in test_mode, then marks the export ready", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    // Draft 1: submitted → included.
    const d1 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d1) throw new Error(d1.error);
    const r1 = await submitDraft(d1.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r1.ok).toBe(true);

    // Draft 2: left as a draft, never submitted → excluded.
    const d2 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d2) throw new Error(d2.error);

    // Draft 3: submitted, then flipped to test_mode via SQL — a test
    // fixture against the disposable scratch DB, not a hand DB change (see
    // AGENTS.md) — the Responses page lists test rows, so the export does too, marked.
    const d3 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d3) throw new Error(d3.error);
    const r3 = await submitDraft(d3.resumeToken, { answers: { name: "Test User", email: "test@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r3.ok).toBe(true);
    if (!r3.ok) throw new Error(r3.code);
    await sql`UPDATE responses SET test_mode = true WHERE id = ${r3.responseId}`;
    if (!r1.ok) throw new Error(r1.code);
    await sql`UPDATE responses SET submitted_at = submitted_at - interval '1 hour' WHERE id = ${r1.responseId}`;

    const exportId = await enqueueCsvExport(formId);
    expect((await sql`SELECT status, kind FROM exports WHERE id = ${exportId}`)[0]).toMatchObject({ status: "pending", kind: "csv" });
    expect((await sql`SELECT count(*)::int AS n FROM job_outbox WHERE kind = 'export.csv'`)[0].n).toBe(1);
    // §8 "Exports are audited" (ruling 15): the enqueue writes exactly one export.request audit.
    expect(await sql`SELECT actor_type, target_id, meta FROM audit_events WHERE action = 'export.request'`).toMatchObject([{ actor_type: "system", target_id: formId, meta: { kind: "csv" } }]);

    const jobs = await leaseJobs(db, "test", 10);
    await processBatch(db, jobs);

    const [job] = await sql`SELECT status FROM job_outbox WHERE kind = 'export.csv'`;
    expect(job.status).toBe("done");

    const csv = (await getObject(`exports/${exportId}.csv`)).toString("utf8");
    const lines = csv.split("\r\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(3); // header + the two submitted rows; the draft stays out
    expect(lines[0]).toContain('"Your name"');
    expect(lines[0]).toContain('"Test response"');
    expect(lines[1]).toContain('"Test User"'); // newest first, as the Responses list
    expect(lines.find((l) => l.includes('"Ada"'))).toMatch(/"No","rsp_[^"]+"$/);
    expect(lines.find((l) => l.includes('"Test User"'))).toMatch(/"Yes","rsp_[^"]+"$/);

    const [row] = await sql`SELECT status, storage_key, retention_at FROM exports WHERE id = ${exportId}`;
    expect(row.status).toBe("ready");
    expect(row.storage_key).toBe(`exports/${exportId}.csv`);
    const daysOut = (new Date(row.retention_at).getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(daysOut).toBeGreaterThan(6.9);
    expect(daysOut).toBeLessThan(7.1);
  });


  it("excludes tombstoned responses and includes them again on restore", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    const keep = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in keep) throw new Error(keep.error);
    expect((await submitDraft(keep.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" })).ok).toBe(true);

    const gone = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in gone) throw new Error(gone.error);
    const rGone = await submitDraft(gone.resumeToken, { answers: { name: "Eve", email: "eve@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    if (!rGone.ok) throw new Error(rGone.code);
    expect((await rightsDelete(rGone.rightsToken, new Request("https://x"))).ok).toBe(true); // rights-delete tombstones the row

    const first = await enqueueCsvExport(formId);
    await runCsvExport(first);
    const csv1 = (await getObject(`exports/${first}.csv`)).toString("utf8");
    expect(csv1).toContain('"Ada"');
    expect(csv1).not.toContain("Eve");

    // admin restore clears the tombstone — flipped via SQL as a test fixture
    // against the disposable scratch DB (see AGENTS.md), not a hand DB change
    await sql`UPDATE responses SET deleted_at = NULL WHERE id = ${rGone.responseId}`;
    const second = await enqueueCsvExport(formId);
    await runCsvExport(second);
    const csv2 = (await getObject(`exports/${second}.csv`)).toString("utf8");
    expect(csv2).toContain('"Ada"');
    expect(csv2).toContain('"Eve"');
  });

  // §5: file_upload columns export as ;-joined signed 7-day URLs for
  // servable files and the literal `expired` for expired ones.
  it("maps file_upload answers to signed URLs (servable) and the literal 'expired'", async () => {
    const filesDef = {
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [
        { id: "att", key: "att", type: "file_upload", label: "Attachments", pageId: "p1", validation: {} },
        { id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} },
      ],
      screens: { thankYou: { title: "Thanks" } },
    };
    const { formId } = await importDefinition(filesDef as never, { key: "fcsv", name: "File CSV", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "fcsv", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${d.responseId}`;
    const ids = ["fil_csvgood0000000", "fil_csvold00000000"];
    for (const id of ids) {
      const key = `files/${d.responseId}/${id}`;
      await sql`INSERT INTO files (id, response_id, field_id, storage_key, name, size, declared_mime)
                VALUES (${id}, ${d.responseId}, 'att', ${key}, 'a.txt', 3, 'text/plain')`;
      await putObject(key, Buffer.from("abc"));
    }
    const r = await submitDraft(d.resumeToken, { answers: { att: ids, note: "hi" } } as never, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    await sql`UPDATE files SET retention_at = now() - interval '1 day' WHERE id = ${ids[1]}`;

    const exportId = await enqueueCsvExport(formId);
    await runCsvExport(exportId);
    const csv = (await getObject(`exports/${exportId}.csv`)).toString("utf8").replace(/^\uFEFF/, "");
    const [header, row] = csv.split("\r\n");
    const attIndex = header.split(",").indexOf('"Attachments"');
    expect(attIndex).toBeGreaterThanOrEqual(0);
    const cell = row.split(",")[attIndex].replace(/^"|"$/g, "");
    const [good, old] = cell.split(";");
    expect(good.startsWith("http")).toBe(true);
    expect(good).toMatch(new RegExp(`/api/public/files/${ids[0]}\\?exp=\\d+&sig=`));
    expect(old).toBe("expired");
    // the 7-day export TTL, not the 1-hour view TTL
    const exp = Number(new URL(good).searchParams.get("exp"));
    const daysOut = (exp - Date.now()) / (24 * 60 * 60 * 1000);
    expect(daysOut).toBeGreaterThan(6.9);
    expect(daysOut).toBeLessThan(7.1);
  });

  it("keeps answers to a question a later version removed: a column after the current ones, worded by the newest version that asked it", async () => {
    const field = (id: string, label: string) => ({ id, key: id, type: "short_text", label, pageId: "p1", validation: {} });
    const defWith = (fields: ReturnType<typeof field>[]) => ({ schemaVersion: 1, pages: [{ id: "p1" }], fields, screens: { thankYou: { title: "Thanks" } } });
    const { formId } = await importDefinition(defWith([field("keep", "Keep"), field("gone", "Gone v1"), field("unasked", "Unasked")]) as never, { key: "vcsv", name: "Versions", dev: true });
    const { versionId: v1 } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    // Later versions as fixture rows against the disposable test database: v2 rewords `gone`, v3 (current) drops it and `unasked`.
    await sql`INSERT INTO form_versions (id, form_id, number, definition) VALUES
      ('ver_csv_v2', ${formId}, 2, ${JSON.stringify(defWith([field("keep", "Keep"), field("gone", "Gone v2"), field("unasked", "Unasked")]))}::jsonb),
      ('ver_csv_v3', ${formId}, 3, ${JSON.stringify(defWith([field("keep", "Keep now")]))}::jsonb)`;
    await sql`UPDATE forms SET published_version_id = 'ver_csv_v3' WHERE id = ${formId}`;
    await sql`INSERT INTO responses (id, form_id, version_id, status, resume_token_hash, submitted_at) VALUES ('rsp_csv_old', ${formId}, ${v1}, 'submitted', 'h-old', now())`;
    await sql`INSERT INTO answers (id, response_id, form_id, version_id, field_id, field_key, value, text) VALUES
      ('ans_csv_1', 'rsp_csv_old', ${formId}, ${v1}, 'keep', 'keep', '"kept"', 'kept'),
      ('ans_csv_2', 'rsp_csv_old', ${formId}, ${v1}, 'gone', 'gone', '"collected"', 'collected')`;

    const exportId = await enqueueCsvExport(formId);
    await runCsvExport(exportId);
    const [header, row] = (await getObject(`exports/${exportId}.csv`)).toString("utf8").replace(/^﻿/, "").split("\r\n");
    expect(header.split(",").slice(0, 3)).toEqual(['"Keep now"', '"Gone v2"', '"Submitted at"']);
    expect(row.split(",").slice(0, 2)).toEqual(['"kept"', '"collected"']);
    expect(header).not.toContain("Unasked");
  });

  it("reads answers in chunks, so a form with more responses than one chunk exports every answer", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const { versionId } = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const n = ID_CHUNK + 1;
    // Bulk fixture rows against the disposable test database.
    await sql`INSERT INTO responses (id, form_id, version_id, status, resume_token_hash, submitted_at)
      SELECT 'rsp_bulk_' || i, ${formId}, ${versionId}, 'submitted', 'h-bulk-' || i, now() - make_interval(secs => i)
      FROM generate_series(1, ${n}) AS i`;
    await sql`INSERT INTO answers (id, response_id, form_id, version_id, field_id, field_key, value, text)
      SELECT 'ans_bulk_' || i, 'rsp_bulk_' || i, ${formId}, ${versionId}, 'name', 'name', to_jsonb('person ' || i), 'person ' || i
      FROM generate_series(1, ${n}) AS i`;

    const exportId = await enqueueCsvExport(formId);
    await runCsvExport(exportId);
    const lines = (await getObject(`exports/${exportId}.csv`)).toString("utf8").split("\r\n").filter((l) => l.length > 0);
    expect(lines).toHaveLength(n + 1);
    expect(lines.filter((l) => /^"person \d+",/.test(l))).toHaveLength(n);
  });

  it("retrying after a successful write but before the status update is a safe no-op", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    const r = await submitDraft(d.resumeToken, { answers: { name: "Ada", email: "ada@example.com", reason: "build" } }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);

    const exportId = await enqueueCsvExport(formId);
    await runCsvExport(exportId);
    const [ready] = await sql`SELECT status, storage_key FROM exports WHERE id = ${exportId}`;
    expect(ready.status).toBe("ready");

    // Simulate a crash between the successful putObject and the status
    // update: flip the row back to pending — a test fixture against the
    // disposable scratch DB (see AGENTS.md), not a hand DB change — then
    // re-run. putObject is write-once, so without the fix this throws
    // ObjectExistsError forever.
    await sql`UPDATE exports SET status = 'pending' WHERE id = ${exportId}`;
    await runCsvExport(exportId);

    const [row] = await sql`SELECT status, storage_key FROM exports WHERE id = ${exportId}`;
    expect(row.status).toBe("ready");
    expect(row.storage_key).toBe(ready.storage_key);
    const csv = await getObject(row.storage_key);
    expect(csv.toString("utf8")).toContain("Ada");
  });
});
