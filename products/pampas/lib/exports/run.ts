import { and, desc, eq, inArray } from "drizzle-orm";
import type { Field } from "@codefoxai/pampas-core";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { db, type DbOrTx } from "@/lib/db/client";
import { answers as answersTable, deletionLedger, exports, files as filesTable, forms, formVersions, responses } from "@/lib/db/schema";
import { EXPORT_URL_TTL_MS, servable, signedFileUrl } from "@/lib/files/signed-url";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { responseListConditions, type ResponseListNarrow } from "@/lib/responses/list-query";
import type { ResponseFilter } from "@/lib/responses/filter";
import { ObjectExistsError, putObject } from "@/lib/storage";
import { buildCsv, type ExportRow } from "./csv";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** Ids per `IN (...)` read: one statement takes at most 65,535 bind parameters, and a big form has more responses. */
export const ID_CHUNK = 5_000;

async function readByIdChunks<T>(ids: string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    for (const row of await read(ids.slice(i, i + ID_CHUNK))) out.push(row);
  }
  return out;
}

/**
 * The Responses list's filters, as the export takes them: the same `ResponseFilter` and narrowing the list reads
 * from its URL, run through the same query builder (`responseListConditions`). Absent, the export is every
 * submitted response not deleted, which is the list's unfiltered "All" view.
 */
export interface ExportListFilter {
  filter: ResponseFilter;
  narrow: ResponseListNarrow;
}

/** Deleted responses wait out their grace period and are never exported, whatever the list was showing. */
export class DeletedExportError extends Error {
  constructor() {
    super("Deleted responses are not exported.");
  }
}

/**
 * Inserts the `exports` row, its `export.csv` job, and the `export.request`
 * audit (§8 "Exports are audited") in one transaction. The audit actor is,
 * in order: `opts.actor` (e.g. the /api/v1 route's apiKey actor), else the
 * `requestedBy` user, else system — a bare call keeps the original audit
 * exactly. `requestedBy` stays a users-FK column, so it stays null for key
 * actors; `auditMeta` extends the audit's meta (the createEmptyForm seam).
 */
export async function enqueueCsvExport(
  formId: string,
  opts: { requestedBy?: string; actor?: Actor; auditMeta?: Record<string, string | number | boolean | null>; list?: ExportListFilter } = {},
): Promise<string> {
  if (opts.list?.filter.filter === "deleted") throw new DeletedExportError();
  // Kept on the job (not the exports row), so a retry runs with the filters it was asked for.
  const list = opts.list ?? null;
  return db.transaction(async (tx) => {
    const id = newId("exp");
    await tx.insert(exports).values({ id, formId, kind: "csv", requestedBy: opts.requestedBy });
    await enqueueJob(tx, "export.csv", { exportId: id, list });
    await writeAudit(tx, {
      actor: opts.actor ?? (opts.requestedBy ? { type: "user", id: opts.requestedBy } : { type: "system" }),
      action: "export.request",
      targetType: "form",
      targetId: formId,
      meta: { kind: "csv", ...(list ? { filtered: true } : {}), ...opts.auditMeta },
    });
    return id;
  });
}

/**
 * A response was erased: the form's ready exports may hold it behind a
 * sign-in-less link for up to RETENTION_MS, so they go now (a CSV is
 * regenerable; one still pending reads the rows when it runs, so it stays).
 * One `kind export` ledger row each inside the caller's tx; returns the keys
 * for the caller's post-commit byte deletion.
 */
export async function dropFormExports(tx: DbOrTx, formId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: exports.id, storageKey: exports.storageKey })
    .from(exports)
    .where(and(eq(exports.formId, formId), eq(exports.status, "ready")));
  if (rows.length === 0) return [];
  await tx.insert(deletionLedger).values(rows.map((e) => ({
    id: newId("led"),
    kind: "export",
    targetId: e.id,
    formId,
    reason: "response_deleted",
    storageKeys: e.storageKey === null ? [] : [e.storageKey],
  })));
  await tx.delete(exports).where(inArray(exports.id, rows.map((e) => e.id)));
  return rows.flatMap((e) => (e.storageKey === null ? [] : [e.storageKey]));
}

/**
 * Columns come from the form's CURRENT published definition (spec §8:
 * exports use the current key order, not whatever order a response's own
 * version had) — but rows can span every version ever published, so every
 * version is loaded too, to resolve `ExportRow.version` (the response's
 * `form_versions.number`) and to add, after the current columns, one for each
 * since-removed field that still holds answers. Answers are matched by field
 * id, not key, so a renamed label doesn't move a column.
 *
 * Idempotent, so the worker's retry-on-failure can never wedge: if a crash
 * lands between a successful `putObject` and the `status='ready'` update
 * below, the retry's `putObject` call would otherwise throw
 * `ObjectExistsError` forever (storage is write-once) until the job goes
 * dead, leaving a correct CSV in storage that's never marked ready. So an
 * already-`ready` export is a no-op, and `ObjectExistsError` from
 * `putObject` is treated as "already written by an earlier attempt" and
 * falls through to the same success path — safe because `putObject` only
 * links a fully-written temp file, so an object existing under the key can
 * never be a partial write.
 */
export async function runCsvExport(exportId: string, list?: ExportListFilter | null): Promise<void> {
  try {
    const [exp] = await db.select().from(exports).where(eq(exports.id, exportId)).limit(1);
    if (!exp) throw new Error(`export ${exportId} not found`);
    if (exp.status === "ready") return; // idempotent re-run — already done
    const [form] = await db.select().from(forms).where(eq(forms.id, exp.formId)).limit(1);
    if (!form || !form.publishedVersionId) throw new Error(`form ${exp.formId} has no published version`);
    const [published] = await db.select().from(formVersions).where(eq(formVersions.id, form.publishedVersionId)).limit(1);

    const rows = await db
      .select()
      .from(responses)
      // The Responses list's own query: unfiltered it is the "All" view (test rows included, marked in `test_mode`,
      // spam included, deleted left out); with the list's filters it is exactly the rows they show.
      .where(and(...responseListConditions(form.id, list?.filter ?? { filter: "all" }, list?.narrow ?? {})))
      .orderBy(desc(responses.submittedAt), desc(responses.id)); // newest first, as the Responses list

    // Every version, newest first: each row's number, and the wording of a question a later version removed.
    const versions = await db.select().from(formVersions).where(eq(formVersions.formId, form.id)).orderBy(desc(formVersions.number));
    const numberByVersionId = new Map(versions.map((v) => [v.id, v.number]));

    const responseIds = rows.map((r) => r.id);
    const answerRows = await readByIdChunks(responseIds, (chunk) => db.select().from(answersTable).where(inArray(answersTable.responseId, chunk)));
    const answersByResponse = new Map<string, Record<string, unknown>>();
    for (const a of answerRows) {
      const bucket = answersByResponse.get(a.responseId) ?? {};
      bucket[a.fieldId] = a.value;
      answersByResponse.set(a.responseId, bucket);
    }

    // A question a later version removed keeps its collected answers: a column after the current ones,
    // worded as the newest version that asked it. One nobody answered adds nothing.
    const answeredFieldIds = new Set(answerRows.map((a) => a.fieldId));
    const columnFieldIds = new Set(published.definition.fields.map((f) => f.id));
    const fields: Field[] = [...published.definition.fields];
    for (const v of versions) {
      for (const f of v.definition.fields) {
        if (!answeredFieldIds.has(f.id) || columnFieldIds.has(f.id)) continue;
        columnFieldIds.add(f.id);
        fields.push(f);
      }
    }

    // §5: file_upload cells export as ;-joined signed URLs, 7-day TTL to
    // match export retention (ruling 9). Every column's file_upload field
    // maps, a removed one's too; a non-servable id exports as the literal `expired`.
    // A signature cell exports the same way: a signed link to the image of the mark.
    const fileFieldIds = fields.filter((f) => f.type === "file_upload").map((f) => f.id);
    const signatureFieldIds = fields.filter((f) => f.type === "signature").map((f) => f.id);
    if ((fileFieldIds.length || signatureFieldIds.length) && responseIds.length) {
      const fileRows = await readByIdChunks(responseIds, (chunk) => db.select().from(filesTable).where(inArray(filesTable.responseId, chunk)));
      const now = new Date();
      const urlByFileId = new Map(fileRows.map((f) => [f.id, servable(f, now) ? signedFileUrl(f.id, EXPORT_URL_TTL_MS) : "expired"]));
      for (const bucket of answersByResponse.values()) {
        for (const fieldId of fileFieldIds) {
          const ids = bucket[fieldId];
          if (Array.isArray(ids)) bucket[fieldId] = ids.map((id) => urlByFileId.get(String(id)) ?? "expired");
        }
        for (const fieldId of signatureFieldIds) {
          const sig = bucket[fieldId];
          if (sig && typeof sig === "object" && !Array.isArray(sig) && "fileId" in sig) {
            bucket[fieldId] = { ...sig, url: urlByFileId.get(String((sig as { fileId: unknown }).fileId)) ?? "expired" };
          }
        }
      }
    }

    const exportRows: ExportRow[] = rows.map((r) => ({
      responseId: r.id,
      submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
      status: r.status,
      verifiedEmail: r.verifiedEmail,
      utm: r.utm,
      durationMs: r.meta.durationMs ?? null,
      version: numberByVersionId.get(r.versionId) ?? 0,
      suspectedSpam: r.suspectedSpam,
      testMode: r.testMode,
      answers: answersByResponse.get(r.id) ?? {},
    }));

    const csv = buildCsv({ fields }, exportRows);
    const storageKey = `exports/${exportId}.csv`;
    try {
      await putObject(storageKey, Buffer.from(csv, "utf8"));
    } catch (err) {
      if (!(err instanceof ObjectExistsError)) throw err;
    }
    await db.update(exports).set({ status: "ready", storageKey, retentionAt: new Date(Date.now() + RETENTION_MS) }).where(eq(exports.id, exportId));
  } catch (err) {
    await db.update(exports).set({ status: "failed" }).where(eq(exports.id, exportId));
    throw err;
  }
}
