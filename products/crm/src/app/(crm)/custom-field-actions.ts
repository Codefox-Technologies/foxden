"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setCustomValues } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { enforceRequired } from "@/modules/data-model/required";

const PAGES: Record<CustomEntity, string> = {
  lead: "/leads",
  contact: "/contacts",
  company: "/companies",
  deal: "/deals",
  partner: "/partners",
  partner_lead: "/partner-leads",
};

/**
 * One custom value edited in place on a record page (Corwin): the text
 * the box held, checked against the field by the same rule as the CSV and MCP
 * writes, with its history row. Anyone signed in, as the record's other
 * fields are. Bound with the record type, the record and the field's key.
 */
export async function setCustomFieldValueAction(entity: CustomEntity, recordId: string, key: string, value: string): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction(async (tx) => {
      await setCustomValues(tx, { entity, recordId, values: { [key]: value }, actorUserId: user.id });
      // Required fields are the four sales record types' (Settings → Customize); a partner's are all optional.
      if (entity !== "partner" && entity !== "partner_lead") await enforceRequired(tx, entity, recordId, [key]);
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath(`${PAGES[entity] ?? "/"}/${recordId}`);
  revalidatePath(PAGES[entity] ?? "/");
  return {};
}
