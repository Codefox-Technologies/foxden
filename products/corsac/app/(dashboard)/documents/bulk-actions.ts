"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { EventActor } from "@/lib/audit/log";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { requireActionUser } from "@/lib/auth/require-page-user";
import { previewCsv, type BulkPreview } from "@/lib/bulk/csv";
import { BulkValidationError, createBulkBatch, templateShape } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";
import { InvalidStateError, getDocument } from "@/lib/documents/service";

/**
 * Bulk send from the dashboard: check a CSV against a template, then confirm.
 * Thin like the neighbouring actions: the rules live in lib/bulk, and confirm
 * re-reads the CSV itself rather than trusting the preview the browser holds,
 * so a row cannot be edited between "Check" and "Send".
 */

// 500 rows of names, addresses and a few prefills fit in a small fraction of
// this; the cap only stops a pasted-in wrong file from being parsed at all.
const MAX_CSV_BYTES = 1_000_000;

type Checked =
  | { error: string }
  | { templateId: string; ownerId: string; actor: EventActor; shape: Awaited<ReturnType<typeof templateShape>> };

async function checkTemplate(templateId: string, csv: string): Promise<Checked> {
  const user = await requireActionUser();
  const tpl = await getDocument(db, templateId);
  // "Not found" for another owner's template as well, as every action does.
  if (!tpl || tpl.deletedAt || tpl.kind !== "template" || !canAccessDocument(user, tpl))
    return { error: "Template not found" };
  if (tpl.archivedAt) return { error: "This template is archived. Restore it to use it again." };
  if (csv.length > MAX_CSV_BYTES) return { error: "That file is too large to be a list of recipients" };
  return { templateId, ownerId: user.id, actor: { name: user.name, email: user.email }, shape: await templateShape(db, templateId) };
}

export async function previewBulkAction(
  templateId: string,
  csv: string,
): Promise<{ error?: string; preview?: BulkPreview }> {
  const c = await checkTemplate(templateId, csv);
  if ("error" in c) return { error: c.error };
  return { preview: previewCsv(c.shape, csv) };
}

export async function confirmBulkAction(templateId: string, csv: string): Promise<{ error?: string }> {
  const c = await checkTemplate(templateId, csv);
  if ("error" in c) return { error: c.error };
  const preview = previewCsv(c.shape, csv);
  if (!preview.ok) return { error: "Fix the rows marked in the preview, then check again" };
  let id: string;
  try {
    ({ id } = await createBulkBatch(db, {
      templateId: c.templateId,
      ownerId: c.ownerId,
      rows: preview.rows.map((r) => r.bulkRow!),
      actor: c.actor,
    }));
  } catch (e) {
    if (e instanceof BulkValidationError || e instanceof InvalidStateError) return { error: e.message };
    throw e;
  }
  revalidatePath("/documents");
  redirect(`/bulk/${id}`);
}
