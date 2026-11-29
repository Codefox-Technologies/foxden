"use server";

import { revalidatePath } from "next/cache";
import { actionError } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { advanceLeadStatus, type LeadWorkingStage } from "@/modules/leads/service";
import { boardFields } from "@/modules/boards/service";
import { EMPTY, isBoardList, type BoardList } from "@/modules/boards/columns";
import { assignLeadAction, patchLeadFieldAction } from "./leads/actions";
import { patchContactFieldAction } from "./contacts/actions";
import { assignCompanyOwnerAction, updateCompanyAction } from "./companies/actions";
import { setCustomFieldValueAction } from "./custom-field-actions";
import { enforceRequired, RequiredFieldsError, type MissingField } from "@/modules/data-model/required";

/**
 * A card dropped on another column of a list's board (Corwin): the
 * field set through the very action its record page saves it with, so the
 * checks, the refusal and the audit row are the page's. A lead's stage moves
 * through the stage bar's service, by the ladder's rules: only to a column the
 * board offers, a move back carrying the person's answer to "Was the earlier
 * move a mistake?".
 */
export async function moveBoardCardAction(
  list: BoardList,
  recordId: string,
  field: string,
  value: string,
  earlierMoveWasMistake: boolean | null = null,
): Promise<{ error?: string; missing?: MissingField[] }> {
  const user = await requireUser();
  if (!isBoardList(list)) return { error: "That list has no board." };
  const target = (await boardFields(db, list)).find((f) => f.key === field);
  const option = target?.options.find((o) => o.value === value);
  // Only a column the board lets you drop on: an archived option or a stage
  // reached from the lead's page is refused here as it is on screen.
  if (!target || (value === EMPTY ? !target.clearable : !option?.droppable)) {
    return { error: "A card can't be moved there. Change it on its page." };
  }

  if (list === "leads" && field === "status") {
    try {
      await db.transaction(async (tx) => {
        await advanceLeadStatus(tx, { leadId: recordId, to: value as LeadWorkingStage, actorUserId: user.id, earlierMoveWasMistake });
        await enforceRequired(tx, "lead", recordId);
      });
    } catch (err) {
      // The sentence and the fields, for the board's fill-in popup (Corwin).
      if (err instanceof RequiredFieldsError) return { error: err.message, missing: err.missing };
      return actionError(err, "Could not move the lead.");
    }
    revalidatePath("/leads");
    revalidatePath(`/leads/${recordId}`);
    revalidatePath("/deals");
    return {};
  }
  if (list === "leads" && (field === "leadSource" || field === "companySize")) return patchLeadFieldAction(recordId, field, value);
  if (list === "leads" && field === "ownerId") return assignLeadAction(recordId, value);
  if (list === "contacts" && (field === "leadSource" || field === "companySize")) return patchContactFieldAction(recordId, field, value);
  if (list === "companies" && field === "accountOwnerId") return assignCompanyOwnerAction(recordId, value);
  if (list === "companies" && field === "companySize") {
    const form = new FormData();
    form.set("companySize", value);
    return updateCompanyAction(recordId, {}, form);
  }
  const entity = list === "leads" ? "lead" : list === "contacts" ? "contact" : "company";
  return setCustomFieldValueAction(entity, recordId, field, value);
}
