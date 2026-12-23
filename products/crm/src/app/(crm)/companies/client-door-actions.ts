"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { letClientIn, shutClientOut, type DoorChange } from "@/modules/library/client-door";

async function pressed(companyId: string, run: (userId: string) => Promise<DoorChange>): Promise<ActionState> {
  const user = await requireUser();
  try {
    const done = await run(user.id);
    revalidatePath(`/companies/${companyId}`);
    return done.ok ? { ok: true, notice: done.notice } : { error: done.error };
  } catch (err) {
    return actionError(err, "That did not work. Try again.");
  }
}

export const letClientInAction = async (companyId: string, contactId: string): Promise<ActionState> => pressed(companyId, (userId) => letClientIn(db, { companyId, contactId, userId }));

export const shutClientOutAction = async (companyId: string, personId: string): Promise<ActionState> => pressed(companyId, (userId) => shutClientOut(db, { companyId, personId, userId }));
