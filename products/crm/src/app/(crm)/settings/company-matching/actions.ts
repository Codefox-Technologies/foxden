"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import {
  addCompanyAlias,
  removeCompanyAlias,
  setCompanyMatchThreshold,
} from "@/modules/contacts/service";
import { mergeCompanies } from "@/modules/companies/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";

/**
 * The registry refuses a threshold outside (0,1] with a written sentence, and a
 * void action threw it into the error boundary instead of onto the form. The
 * input's own `min`/`max` keep the rest in the browser, but not 0 — HTML has
 * no exclusive minimum — so 0 is the one refusal this form can produce, and it
 * has to come back as words.
 */
export async function setThresholdAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const owner = await requireAdmin();
  const value = Number(formData.get("threshold"));
  try {
    await db.transaction((tx) => setCompanyMatchThreshold(tx, value, owner.id));
  } catch (err) {
    return actionError(err, "Could not save the threshold.");
  }
  revalidatePath("/settings/company-matching");
  return {};
}

export async function addAliasAction(formData: FormData): Promise<void> {
  const owner = await requireAdmin();
  const alias = String(formData.get("alias") ?? "");
  const companyId = String(formData.get("companyId") ?? "");
  await db.transaction((tx) => addCompanyAlias(tx, { alias, companyId }, owner.id));
  revalidatePath("/settings/company-matching");
}

export async function removeAliasAction(alias: string, companyId: string): Promise<void> {
  const owner = await requireAdmin();
  await db.transaction((tx) => removeCompanyAlias(tx, { alias, companyId }, owner.id));
  revalidatePath("/settings/company-matching");
}

/**
 * Fold the checked duplicates into the chosen keeper. Destructive and not
 * undoable, so the form names the keeper explicitly rather than picking one --
 * see mergeCompanies for what it does and deliberately does not merge.
 *
 * Returns its refusal rather than throwing it: a merge that would move a deal
 * that entered the Pulse handoff stage is refused with a sentence saying what
 * to do, and as a void action that sentence landed in the error boundary
 * instead.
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
  revalidatePath("/settings/company-matching");
  revalidatePath("/companies");
  return {};
}
