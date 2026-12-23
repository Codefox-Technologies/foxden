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
import { askOffered } from "@/lib/ask/limits";
import { canEditLive } from "@/lib/collab/page-token";
import { getPage } from "@/lib/pages/queries";
import { isStarterTemplate } from "@/lib/templates/starters";
import { MARKED } from "./words";

/**
 * Each action asks for its person itself, and lib/templates/ decides what they may do. A refusal written
 * for a person reaches them; a database error does not.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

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

export async function templatesForAction(spaceId: string): Promise<Offered | { error: string }> {
  try {
    const user = await requireActionUser();
    return (await templatesFor(getDb(), viewerOf(user), spaceId)) ?? { own: [], organisation: [] };
  } catch (err) {
    return actionError(err, "Could not list the templates.");
  }
}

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

/** Only a live, empty editor asks for these. Applying a choice still checks it in templateText. */
export async function pageStarterAction(pageId: string) {
  const viewer = viewerOf(await requireActionUser());
  const db = getDb();
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "doc" || page.space.kind === "mirrored" || !canEditLive(page)) return null;
  const [offered, ai] = await Promise.all([templatesFor(db, viewer, page.spaceId), askOffered(db, viewer.organisationId)]);
  if (!offered) return null;
  // The organisation's built-in templates are written for agents. People get plain outlines instead.
  const templates = [
    ...offered.own,
    ...offered.organisation.filter((t) => !isStarterTemplate(t.title)),
  ].filter((t) => t.id !== pageId && t.kind === "doc").slice(0, 8)
    .map((t) => ({ id: t.id, title: t.title, from: t.spaceId === page.spaceId ? null : t.spaceName }));
  return { templates, ai };
}

export async function templateTextAction(pageId: string, templateId: string): Promise<ActionState & { markdown?: string }> {
  try {
    const got = await templateText(getDb(), viewerOf(await requireActionUser()), pageId, templateId);
    return got.ok ? { ok: true, markdown: got.markdown } : { error: got.message };
  } catch (error) {
    return actionError(error, "Could not read the template.");
  }
}
