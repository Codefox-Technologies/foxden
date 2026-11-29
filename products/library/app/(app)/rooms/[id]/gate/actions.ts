"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { addStep, decideApproval, moveStep, publishTerms, removeStep, updateStep } from "@/lib/rooms/gate/manage";
import type { FormValues } from "@/lib/rooms/gate/steps/step";

/**
 * A room's Gate tab's actions (design §11.4). Each asks for its person itself; lib/rooms/gate/manage.ts
 * decides what they may do (the room's owner and its space's managers change the gate; the person an
 * approval names, and the managers, decide it), and each step's kind checks its own settings.
 */

const values = (form: FormData): FormValues => {
  const out: FormValues = {};
  for (const [k, v] of form.entries()) if (typeof v === "string" && !k.startsWith("$")) out[k] = v;
  return out;
};
const refresh = (roomId: string) => revalidatePath(`/rooms/${roomId}`, "layout");

export async function addStepAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await addStep(getDb(), viewerOf(user), roomId, String(form.get("kind") ?? ""), values(form));
    refresh(roomId);
    return { ok: true, notice: "Step added." };
  } catch (err) {
    return actionError(err, "Could not add the step.");
  }
}

export async function updateStepAction(roomId: string, stepId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await updateStep(getDb(), viewerOf(user), stepId, values(form));
    refresh(roomId);
    return { ok: true, notice: "Saved." };
  } catch (err) {
    return actionError(err, "Could not save the step.");
  }
}

export async function moveStepAction(roomId: string, stepId: string, direction: "up" | "down"): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await moveStep(getDb(), viewerOf(user), stepId, direction);
    refresh(roomId);
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not move the step.");
  }
}

export async function removeStepAction(roomId: string, stepId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await removeStep(getDb(), viewerOf(user), stepId);
    refresh(roomId);
    return { ok: true, notice: "Step removed." };
  } catch (err) {
    return actionError(err, "Could not remove the step.");
  }
}

export async function publishTermsAction(roomId: string, stepId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const version = await publishTerms(getDb(), viewerOf(user), stepId);
    refresh(roomId);
    return { ok: true, notice: `Version ${version} of the terms is published.` };
  } catch (err) {
    return actionError(err, "Could not publish the terms.");
  }
}

export async function decideAction(roomId: string, approvalId: string, decision: "approved" | "declined"): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await decideApproval(getDb(), viewerOf(user), approvalId, decision);
    refresh(roomId);
    return { ok: true, notice: decision === "approved" ? (mailConfig() ? "Let in. They are told by email." : "Let in.") : "Declined." };
  } catch (err) {
    return actionError(err, "Could not record the decision.");
  }
}
