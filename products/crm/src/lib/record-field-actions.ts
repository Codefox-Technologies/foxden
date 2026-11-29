import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { actionError } from "@codefox/shared/http/action";
import { requireUser } from "@/lib/session";

/**
 * The header's owner menu for a record whose service takes the owner directly
 * (lead, partner, partnership lead): empty is unassigned, a refusal comes back
 * to the menu, and the list and the record's own page are revalidated. The
 * three actions were the same dozen lines apart from the service call.
 */
export async function assignOwnerAction(
  listPath: string,
  recordId: string,
  ownerId: string,
  assign: (tx: DbOrTx, ownerId: string | null, actorUserId: string) => Promise<unknown>,
): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => assign(tx, ownerId || null, user.id));
  } catch (err) {
    return actionError(err, "Could not change the owner.");
  }
  revalidatePath(listPath);
  revalidatePath(`${listPath}/${recordId}`);
  return {};
}

/**
 * One field of a record whose Edit action is the single way to save it (deal,
 * company): the inline editor and the owner menu post that field alone through
 * the same action, so its validation, required fields and revalidation are the
 * Edit form's.
 */
export function submitOneField<S>(
  update: (recordId: string, previous: S, formData: FormData) => Promise<S>,
  recordId: string,
  field: string,
  value: string,
): Promise<S> {
  const formData = new FormData();
  formData.set(field, value);
  return update(recordId, {} as S, formData);
}
