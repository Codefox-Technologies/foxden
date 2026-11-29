"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { createPageAction } from "@/app/(app)/actions";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { templateText } from "@/lib/templates/text";
import type { TemplateScope } from "@/lib/db/schema";
import { copyTemplate } from "@/lib/templates/copy";
import { templatesFor, type Offered } from "@/lib/templates/list";
import { setTemplateScope } from "@/lib/templates/mark";
import { setOfferOrganisationTemplates } from "@/lib/templates/settings";
import { addStarterTemplates } from "@/lib/templates/starters";
import { MARKED } from "./words";

/**
 * Templates' server actions. Each asks for its person itself, and lib/templates/
 * decides what they may do; a refusal written for a person reaches them, a database error does not.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

/** A page made a template for its space or the organisation, or an ordinary page again. */
export async function setTemplateScopeAction(pageId: string, scope: TemplateScope | null): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { from, to } = await setTemplateScope(getDb(), viewerOf(user), pageId, scope);
    revalidatePath("/", "layout");
    return from === to ? { ok: true } : { ok: true, notice: MARKED[to ?? "none"] };
  } catch (err) {
    return actionError(err, "Could not change the template.");
  }
}

/** What "New page" offers to start from in a space: its own templates, and the organisation's where it takes them. */
export async function templatesForAction(spaceId: string): Promise<Offered | { error: string }> {
  try {
    const user = await requireActionUser();
    return (await templatesFor(getDb(), viewerOf(user), spaceId)) ?? { own: [], organisation: [] };
  } catch (err) {
    return actionError(err, "Could not list the templates.");
  }
}

/** New page, from a template when one is chosen (copied with its pages inside), else a blank page as before. */
export async function newPageAction(prev: ActionState, form: FormData): Promise<ActionState> {
  const templateId = text(form, "template");
  if (!templateId) return createPageAction(prev, form);
  let pageId: string;
  try {
    const user = await requireActionUser();
    const copied = await copyTemplate(viewerOf(user), { templateId, spaceId: text(form, "spaceId"), parentId: text(form, "parentId") || null, title: text(form, "title") });
    if (!copied.ok) return { error: copied.message };
    pageId = copied.pageId;
  } catch (err) {
    return actionError(err, "Could not make the page from the template.");
  }
  revalidatePath("/", "layout");
  redirect(`/p/${pageId}?made=1`);
}

/** A space's managers' switch for whether the organisation's templates are offered there. */
export async function setOfferOrganisationTemplatesAction(spaceId: string, on: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setOfferOrganisationTemplates(getDb(), viewerOf(user), spaceId, on);
    revalidatePath("/", "layout");
    return { ok: true, notice: on ? "Saved. New pages here can start from the organisation's templates too." : "Saved. New pages here start from this space's own templates only." };
  } catch (err) {
    return actionError(err, "Could not change the setting.");
  }
}

/** Settings, Templates: an admin adds the starter templates the organisation has not got, and instructions for each type with none (lib/templates/starters.ts). */
export async function addStarterTemplatesAction(_prev: ActionState): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { added, instructed } = await addStarterTemplates(getDb(), viewerOf(user));
    revalidatePath("/", "layout");
    const said = [
      ...(added.length ? [`Added ${added.join(", ")}, in Templates.`] : []),
      ...(instructed.length ? [`${instructed.join(", ")} now follow Instructions for agents.`] : []),
    ];
    return { ok: true, notice: said.length ? said.join(" ") : "The organisation has every starter template already." };
  } catch (err) {
    return actionError(err, "Could not add the starter templates.");
  }
}

/** A template's text, for starting an empty page from it in the editor: lib/templates/text.ts decides who may have which. */
export async function templateTextAction(pageId: string, templateId: string): Promise<ActionState & { markdown?: string }> {
  try {
    const got = await templateText(getDb(), viewerOf(await requireActionUser()), pageId, templateId);
    return got.ok ? { ok: true, markdown: got.markdown } : { error: got.message };
  } catch (error) {
    return actionError(error, "Could not read the template.");
  }
}
