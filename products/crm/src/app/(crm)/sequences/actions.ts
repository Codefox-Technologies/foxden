"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { createSequence, updateSequence, type SequenceInput } from "@/modules/sequences/service";

/**
 * The Sequences page's Edit mode (configuration plan, Later, PROC-15): New
 * sequence and each card's Edit save through the services `create_sequence`
 * and `update_sequence` call, so the page and an agent get the same refusals.
 * Admins only.
 */
export async function createSequenceAction(input: SequenceInput & { brandId: string }): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => createSequence(tx, admin.id, input));
  } catch (err) {
    return actionError(err, "Could not create the sequence.");
  }
  revalidatePath("/sequences");
  return {};
}

export async function updateSequenceAction(id: string, input: Partial<SequenceInput>): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => updateSequence(tx, admin.id, id, input));
  } catch (err) {
    return actionError(err, "Could not save the sequence.");
  }
  revalidatePath("/sequences");
  return {};
}
