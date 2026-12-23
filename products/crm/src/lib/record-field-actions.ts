import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { actionError } from "@codefox/shared/http/action";
import { requireUser } from "@/lib/session";

/**
 * For a record whose service takes the owner directly: empty is unassigned, and a refusal comes back to
 * the menu.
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
 * For a record whose Edit action is the single way to save it: one field posted alone through the same
 * action, so its validation and required fields are the Edit form's.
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
