"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { refusePaperKindTemplate, setPaperKind } from "@/modules/paper/kinds";

/**
 * "Edit list…" on a deal's paper panel (DEAL-01): a pipeline's paper
 * kinds, added, renamed, moved, archived, marked as closing the deal and given
 * their own Corsac template, each one call into `setPaperKind`, the service
 * `set_paper_kind` calls too. Admins only. Bound with the pipeline.
 */
async function run(input: Parameters<typeof setPaperKind>[2]): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    // Corsac is asked about the kind's own template before the transaction opens, never inside it.
    await refusePaperKindTemplate(db, input);
    await db.transaction((tx) => setPaperKind(tx, admin.id, input));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}

export async function addPaperKindAction(pipelineId: string, option: { label: string; value: string; after?: string }): Promise<ActionState> {
  return run({ pipelineId, key: option.value, label: option.label, add: true, ...(option.after ? { after: option.after } : {}) });
}

export async function setPaperKindAction(
  pipelineId: string,
  key: string,
  change: { label?: string; after?: string | null; archived?: boolean; role?: string | null; templateId?: string | null },
): Promise<ActionState> {
  const { role, ...rest } = change;
  return run({ pipelineId, key, ...rest, ...(role !== undefined ? { closesDeal: role === "closes" } : {}) });
}
