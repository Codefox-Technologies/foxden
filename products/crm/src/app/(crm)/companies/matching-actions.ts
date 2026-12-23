"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import {
  addCompanyAlias,
  removeCompanyAlias,
} from "@/modules/contacts/service";
import { mergeCompanies } from "@/modules/companies/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";

export async function addAliasAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const owner = await requireAdmin();
  const alias = String(formData.get("alias") ?? "");
  const companyId = String(formData.get("companyId") ?? "");
  try {
    await db.transaction((tx) => addCompanyAlias(tx, { alias, companyId }, owner.id));
  } catch (err) {
    return actionError(err, "Could not save that name.");
  }
  revalidatePath(`/companies/${companyId}`);
  return {};
}

export async function removeAliasAction(alias: string, companyId: string): Promise<void> {
  const owner = await requireAdmin();
  await db.transaction((tx) => removeCompanyAlias(tx, { alias, companyId }, owner.id));
  revalidatePath(`/companies/${companyId}`);
}

/**
 * Not undoable, so the form names the keeper (`mergeCompanies` says what does and does not merge). The
 * refusal is returned, not thrown: a merge that would move a deal past the Pulse handoff stage is refused
 * with a sentence.
 */
export async function mergeCompaniesAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const owner = await requireAdmin();
  const keepId = String(formData.get("keepId") ?? "");
  const mergeIds = formData.getAll("mergeId").map(String).filter(Boolean);
  if (!keepId || mergeIds.length === 0) return {};
  try {
    await db.transaction((tx) => mergeCompanies(tx, { keepId, mergeIds }, owner.id));
  } catch (err) {
    return actionError(err, "Could not merge the companies.");
  }
  revalidatePath("/companies");
  return {};
}
