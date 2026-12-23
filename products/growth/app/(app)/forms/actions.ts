"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { archiveForm, createForm, readChange, updateForm, type FormInput } from "@/lib/forms/forms";
import { releaseFormChange, sendBackFormChange } from "@/lib/forms/held-changes";
import { sendBackNewForm, turnOnForm } from "@/lib/forms/switched-off";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a form's file is saved by (lib/forms/forms.ts, lib/mcp/form-files.ts), so the
 * refusals and activity entries are the same.
 */

const where = (id: string) => `/forms/${id}`;

export async function createFormAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    // The screen makes nothing without a name (a file without one is named after itself).
    const name = String(form.get("name") ?? "").trim();
    if (!name) return { error: "Give it a name first." };
    const done = await createForm(getDb(), await requireActionUser(), { name }, { via: "screen" });
    if ("error" in done) return done;
    id = done.id;
    planNote = await addToPlan(form.get("plan"), "form", id);
  } catch (err) {
    return actionError(err, "The form could not be made. Try again.");
  }
  revalidatePath("/forms");
  redirect(withPlanNote(where(id), planNote));
}

/** Only what is given changes. */
export async function saveFormAction(id: string, input: FormInput): Promise<ActionState & { changed?: string[] }> {
  try {
    const done = await updateForm(getDb(), await requireActionUser(), id, input, { via: "screen" });
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath("/forms");
    return { notice: done.changed.length ? "Saved. The form's page shows it now." : "Nothing changed.", changed: done.changed };
  } catch (err) {
    return actionError(err, "The form could not be saved. Try again.");
  }
}

export async function archiveFormAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveForm(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The form could not be archived. Try again.");
  }
  revalidatePath("/forms");
  redirect("/forms?show=archived");
}

/** Bound to the card the person saw (its fingerprint, bound when the card was drawn). A person's act; no tool. */
export async function releaseFormChangeAction(formId: string, changeId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseFormChange(getDb(), await requireActionUser(), changeId, { fingerprint }, readChange);
    if ("error" in done) return done;
    revalidatePath(where(formId));
    revalidatePath("/forms");
    return { notice: "Released. Visitors read it now." };
  } catch (err) {
    return actionError(err, "The change could not be released. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackFormChangeAction(formId: string, changeId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackFormChange(getDb(), await requireActionUser(), changeId, form.get("reason"));
    if ("error" in done) return done;
    revalidatePath(where(formId));
    return { notice: "Sent back." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

/** Bound to the form and the ask as the card drew them. A person's act; no tool. */
export async function turnOnFormAction(formId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await turnOnForm(getDb(), await requireActionUser(), formId, { fingerprint });
    if ("error" in done) return done;
    revalidatePath(where(formId));
    revalidatePath("/forms");
    return { notice: "Turned on. It takes sign-ups now." };
  } catch (err) {
    return actionError(err, "The form could not be turned on. Try again.");
  }
}

/** It stays switched off. A person's act; no tool. */
export async function sendBackNewFormAction(formId: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackNewForm(getDb(), await requireActionUser(), formId, form.get("reason"), { fingerprint });
    if ("error" in done) return done;
    revalidatePath(where(formId));
    return { notice: "Sent back. It stays switched off." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}
