import { beforeEach, describe, expect, it } from "vitest";
import { db, sql } from "@/lib/db/client";
import { leaseJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { registerAllHandlers } from "@/lib/jobs/register";
import { listResponses } from "@/lib/responses/admin";
import { getObject } from "@/lib/storage";
import { resetDb } from "@/lib/test/db";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";
import { DeletedExportError, enqueueCsvExport, type ExportListFilter } from "./run";

/** Export the way the Responses page does, run the worker, and read back the response ids in the CSV. */
async function exportedNotes(formId: string, list?: ExportListFilter): Promise<string[]> {
  const exportId = await enqueueCsvExport(formId, list ? { list } : {});
  await processBatch(db, await leaseJobs(db, "test", 10));
  const csv = (await getObject(`exports/${exportId}.csv`)).toString("utf8");
  return ["note 0", "note 1", "note 2", "note 3"].filter((note) => csv.includes(`"${note}"`));
}

describe("csv export with the Responses list's filters", () => {
  beforeEach(async () => {
    await resetDb();
    registerAllHandlers();
  });

  async function seed() {
    const { formId, responseIds } = await seedPublishedFormWithResponses(4);
    // note 0: spam,. note 1: verified,. note 2:. note 3: deleted,.
    await sql`UPDATE responses SET submitted_at = '2026-08-01T12:00:00Z', suspected_spam = true WHERE id = ${responseIds[0]}`;
    await sql`UPDATE responses SET submitted_at = '2026-08-10T12:00:00Z', verified_email = 'a@example.com' WHERE id = ${responseIds[1]}`;
    await sql`UPDATE responses SET submitted_at = '2026-08-20T12:00:00Z' WHERE id = ${responseIds[2]}`;
    await sql`UPDATE responses SET submitted_at = '2026-08-20T13:00:00Z', deleted_at = now() WHERE id = ${responseIds[3]}`;
    return formId;
  }

  it("with no filters exports every live response, as before (deleted stay out)", async () => {
    const formId = await seed();
    expect(await exportedNotes(formId)).toEqual(["note 0", "note 1", "note 2"]);
  });

  it("a status filter exports only the rows the list shows for it", async () => {
    const formId = await seed();
    expect(await exportedNotes(formId, { filter: { filter: "spam" }, narrow: {} })).toEqual(["note 0"]);
    expect(await exportedNotes(formId, { filter: { filter: "all", verified: "yes" }, narrow: {} })).toEqual(["note 1"]);
    expect(await exportedNotes(formId, { filter: { filter: "all", verified: "no" }, narrow: {} })).toEqual(["note 0", "note 2"]);
  });

  it("a date range and a search narrow the export exactly as they narrow the list", async () => {
    const formId = await seed();
    const range = { filter: { filter: "all" as const }, narrow: { from: "2026-08-05", to: "2026-08-15" } };
    expect(await exportedNotes(formId, range)).toEqual(["note 1"]);
    const search = { filter: { filter: "all" as const }, narrow: { q: "note 2" } };
    expect(await exportedNotes(formId, search)).toEqual(["note 2"]);
    // The same filter on the list gives the same rows: one query builder, no drift.
    for (const list of [range, search, { filter: { filter: "spam" as const }, narrow: {} }]) {
      const listed = await listResponses(formId, list.filter, list.narrow);
      const exported = await exportedNotes(formId, list);
      expect(exported).toHaveLength(listed.length);
    }
  });

  it("a filter that matches nothing exports a header and no rows", async () => {
    const formId = await seed();
    expect(await exportedNotes(formId, { filter: { filter: "all" }, narrow: { from: "2030-01-01" } })).toEqual([]);
  });

  it("never exports deleted responses, even when the list was showing them", async () => {
    const formId = await seed();
    await expect(enqueueCsvExport(formId, { list: { filter: { filter: "deleted" }, narrow: {} } })).rejects.toBeInstanceOf(DeletedExportError);
    expect((await sql`SELECT count(*)::int AS n FROM exports WHERE form_id = ${formId}`)[0].n).toBe(0);
  });

  it("records that the export was filtered in its audit, and not when it was not", async () => {
    const formId = await seed();
    await enqueueCsvExport(formId, { list: { filter: { filter: "spam" }, narrow: {} } });
    await enqueueCsvExport(formId);
    const rows = await sql`SELECT meta FROM audit_events WHERE action = 'export.request' ORDER BY at, id`;
    expect(rows[0].meta).toMatchObject({ kind: "csv", filtered: true });
    expect(rows[1].meta).toEqual({ kind: "csv" });
  });
});
