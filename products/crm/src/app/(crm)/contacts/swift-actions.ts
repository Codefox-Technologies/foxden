"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { addToGrowthSequence, stopGrowthOutreach } from "@/modules/integrations/growth/person";
import { stopRecordOutreach } from "@/modules/integrations/growth/record";

function redraw() {
  revalidatePath("/contacts/[id]", "page");
  revalidatePath("/leads/[id]", "page");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

export async function addToSequenceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser();
  const [contactId, sequenceId, key] = [field(form, "contactId"), field(form, "sequenceId"), field(form, "key")];
  if (!contactId || !key) return { error: "Reload the page and try again." };
  if (!sequenceId) return { error: "Choose a sequence." };
  try {
    const done = await addToGrowthSequence(db, { contactId, sequenceId, reason: field(form, "reason") || null, key, userId: user.id });
    if (!done.ok) return { error: done.words };
    redraw();
    return { notice: done.words };
  } catch (err) {
    return actionError(err, "They could not be added.");
  }
}

export async function stopOutreachAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    const done = await stopGrowthOutreach(db, { contactId: field(form, "contactId"), userId: user.id });
    if (!done.ok) return { error: done.words };
    redraw();
    return { notice: done.words };
  } catch (err) {
    return actionError(err, "Their outreach could not be stopped.");
  }
}

export async function stopRecordOutreachAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser();
  const [dealId, companyId] = [field(form, "dealId"), field(form, "companyId")];
  if (!dealId && !companyId) return { error: "Reload the page and try again." };
  try {
    const done = await stopRecordOutreach(db, { subject: dealId ? { dealId } : { companyId }, userId: user.id });
    if (!done.ok) return { error: done.words };
    revalidatePath(dealId ? "/deals/[id]" : "/companies/[id]", "page");
    return { notice: done.words };
  } catch (err) {
    return actionError(err, "Their outreach could not be stopped.");
  }
}
