"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";
import { draftEmail } from "@/lib/design/draft";
import { archiveTemplate, createTemplate, duplicateTemplate, updateTemplate } from "@/lib/design/templates";
import { sendDesignTest } from "@/lib/mail/test-send";

/**
 * Each is one call to the function a tool calls (lib/design/), so the refusals and activity entries are the
 * same.
 */

export async function createTemplateAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const done = await createTemplate(getDb(), await requireActionUser(), { name: String(form.get("name") ?? ""), starter: String(form.get("starter") ?? "blank") });
    if ("error" in done) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The template could not be made. Try again.");
  }
  revalidatePath("/templates");
  redirect(`/templates/${id}`);
}

export async function saveTemplateAction(id: string, input: { document: EmailDocument; name?: string; description?: string }): Promise<ActionState> {
  try {
    const done = await updateTemplate(getDb(), await requireActionUser(), id, { document: input.document, name: input.name, description: input.description });
    if ("error" in done) return done;
    revalidatePath("/templates");
    revalidatePath(`/templates/${id}`);
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The template could not be saved. Try again.");
  }
}

export async function renameTemplateAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateTemplate(getDb(), await requireActionUser(), id, { name: String(form.get("name") ?? ""), description: String(form.get("description") ?? "") });
    if ("error" in done) return done;
    revalidatePath("/templates");
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The template could not be renamed. Try again.");
  }
}

export async function duplicateTemplateAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const done = await duplicateTemplate(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    copy = done.id;
  } catch (err) {
    return actionError(err, "The template could not be copied. Try again.");
  }
  revalidatePath("/templates");
  redirect(`/templates/${copy}`);
}

export async function archiveTemplateAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveTemplate(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    revalidatePath("/templates");
    return { notice: `${done.name} archived.` };
  } catch (err) {
    return actionError(err, "The template could not be archived. Try again.");
  }
}

/** The design as it stands, to the person asking. */
export async function sendTemplateTestAction(id: string, input: { document: EmailDocument; senderId?: string; name?: string; show?: string[] | "every"; asContactId?: string }): Promise<ActionState> {
  try {
    const done = await sendDesignTest(getDb(), await requireActionUser(), { document: input.document, templateId: id, senderId: input.senderId, subject: input.name, show: input.show, asContactId: input.asContactId });
    if ("error" in done) return done;
    return { notice: done.outcome === "captured" ? `The test went to this server's test mailbox, as ${done.to}.` : `A test is on its way to ${done.to}, from ${done.sender.email}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

/** Nothing is saved. */
export async function draftEmailAction(input: { notes: string; tone: string }): Promise<ActionState & { document?: EmailDocument; notes?: string[] }> {
  try {
    // "Our voice" is no tone of its own: the brand voice alone.
    const done = await draftEmail(getDb(), await requireActionUser(), { notes: input.notes, tone: input.tone === "voice" ? undefined : input.tone });
    if ("error" in done) return done;
    return { document: done.document, notes: done.notes };
  } catch (err) {
    return actionError(err, "The draft could not be made. Try again in a minute.");
  }
}
