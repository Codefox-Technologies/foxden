"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePageActor } from "@/lib/auth/page";
import { previewTemplate } from "@/lib/cfg/documents";
import { isDomainError } from "@/lib/core/errors";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { fieldKey } from "@/lib/ui/keys";
import { createTemplate, publishTemplateVersion, setTemplateArchived } from "@/lib/documents/templates";

/** Templates are saved directly, not as a change set; each publish is an immutable new version. */
export interface TemplateState { error?: string; notice?: string; html?: string }

const fail = (e: unknown): TemplateState => {
  if (!isDomainError(e)) throw e;
  return { error: e.message };
};

export async function createTemplateAction(_: TemplateState, form: FormData): Promise<TemplateState> {
  const actor = await requirePageActor("/settings/documents");
  let id: string;
  try {
    id = (await withCommandTx((tx) => createTemplate({ tx, actor }, { key: form.get("key") || fieldKey(String(form.get("name") ?? ""), []), name: form.get("name"), objectType: form.get("objectType") }))).id;
  } catch (e) {
    return fail(e);
  }
  redirect(`/settings/documents/${id}`);
}

const pageOf = (form: FormData) => ({
  format: String(form.get("format") ?? "A4"), landscape: form.get("landscape") === "on",
  margin: String(form.get("margin") ?? "15mm"), pageNumbers: form.get("pageNumbers") === "on",
});

export async function previewTemplateAction(_: TemplateState, form: FormData): Promise<TemplateState> {
  const actor = await requirePageActor("/settings/documents");
  try {
    return await withReadSnapshot((tx) => previewTemplate(tx, actor, {
      templateId: form.get("templateId"), recordId: form.get("recordId"), body: form.get("body"), css: form.get("css") ?? "",
    }));
  } catch (e) {
    return fail(e);
  }
}

export async function publishTemplateAction(_: TemplateState, form: FormData): Promise<TemplateState> {
  const actor = await requirePageActor("/settings/documents");
  const templateId = String(form.get("templateId") ?? "");
  try {
    const v = await withCommandTx((tx) => publishTemplateVersion({ tx, actor }, { templateId, body: form.get("body"), css: form.get("css") ?? "", page: pageOf(form) }));
    revalidatePath(`/settings/documents/${templateId}`);
    return { notice: `Published version ${v.version}. New documents use it; earlier ones keep theirs.` };
  } catch (e) {
    return fail(e);
  }
}

export async function setTemplateArchivedAction(_: TemplateState, form: FormData): Promise<TemplateState> {
  const actor = await requirePageActor("/settings/documents");
  const templateId = String(form.get("templateId") ?? "");
  try {
    await withCommandTx((tx) => setTemplateArchived({ tx, actor }, { templateId, archived: form.get("archived") === "1" }));
    revalidatePath("/settings/documents", "layout");
    return { notice: form.get("archived") === "1" ? "Archived." : "Restored." };
  } catch (e) {
    return fail(e);
  }
}
