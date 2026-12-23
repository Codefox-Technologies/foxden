"use server";

import { acceptResponseAction, deleteResponseAction, restoreResponseAction } from "@/app/(admin)/forms/actions";
import { summariseResponses, type SummariseResult } from "@/lib/ai/summarise";
import { writeAudit } from "@/lib/audit/write";
import { requirePageUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
import { DeletedExportError, enqueueCsvExport } from "@/lib/exports/run";
import { getExportStatus, type ExportStatus } from "@/lib/exports/status";
import { RESPONSE_LIST_LIMIT } from "@/lib/responses/admin";
import type { ResponseFilter } from "@/lib/responses/filter";
import { readListParams, type ListSearchParams } from "./list-params";

/** `params` is the list's own URL state, read by the list's own parser, so the export is the rows the list shows. */
export async function startCsvExportAction(formId: string, params: ListSearchParams): Promise<{ id: string }> {
  const user = await requirePageUser(`/forms/${formId}/responses`);
  const { filter, narrow } = readListParams(params ?? {});
  try {
    const id = await enqueueCsvExport(formId, { requestedBy: user.id, list: { filter, narrow } });
    return { id };
  } catch (err) {
    if (err instanceof DeletedExportError) throw new Error("Deleted responses are not exported. Switch the list to All responses first.");
    throw err;
  }
}

export async function checkCsvExportAction(formId: string, exportId: string): Promise<ExportStatus> {
  await requirePageUser(`/forms/${formId}/responses`);
  const status = await getExportStatus(exportId);
  return status ?? { id: exportId, status: "failed", url: null, expiresAt: null };
}

// The list's row menu surfaces a returned `error` as a toast, so the codes
// the shared actions return become words here. A response accepted
// elsewhere in the meantime is the outcome the person asked for.
export async function acceptFromListAction(formId: string, responseId: string): Promise<{ error?: string }> {
  const result = await acceptResponseAction(formId, responseId);
  return result.error === "not_flagged" ? {} : result;
}

export async function restoreFromListAction(formId: string, responseId: string): Promise<{ error?: string }> {
  const result = await restoreResponseAction(formId, responseId);
  return result.error === "not_restorable" ? { error: "This response can no longer be restored." } : result;
}

// ponytail: one operator delete per id, each audited on its own; a page holds at most RESPONSE_LIST_LIMIT.
export async function deleteManyFromListAction(formId: string, responseIds: string[]): Promise<{ deleted: number; error?: string }> {
  if (!Array.isArray(responseIds) || responseIds.length > RESPONSE_LIST_LIMIT) return { deleted: 0, error: "Select fewer responses." };
  let deleted = 0;
  for (const responseId of responseIds) {
    if (typeof responseId === "string" && !(await deleteResponseAction(formId, responseId)).error) deleted++;
  }
  const failed = responseIds.length - deleted;
  return failed ? { deleted, error: `${failed} could not be deleted. Try again.` } : { deleted };
}

export async function summariseResponsesAction(formId: string, filter: ResponseFilter, force = false): Promise<SummariseResult> {
  const user = await requirePageUser(`/forms/${formId}/responses?view=summary`);
  try {
    const result = await summariseResponses(formId, filter, { force, externalUserId: user.id });
    if (result.status === "ready") {
      await writeAudit(db, {
        actor: { type: "user", id: user.id },
        action: "ai.summarise",
        targetType: "form",
        targetId: formId,
        meta: { responses: result.responses, dropped: result.dropped, cached: result.cached },
      });
    }
    return result;
  } catch {
    return { status: "unavailable", reason: "request_failed" };
  }
}
