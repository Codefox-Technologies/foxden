"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createForm } from "@/lib/forms/forms";
import { checkPage, type FormFacts, type PageBlock, type PageDocument } from "@/lib/pages/document";
import { formFacts, formViews } from "@/lib/pages/findings";
import { archivePage, createPage, restorePage, updatePage } from "@/lib/pages/pages";
import { publishAsked, publishPage, restorePageVersion, sendBackPage, unpublishPage } from "@/lib/pages/publish";
import type { FormView } from "@/lib/pages/render";
import type { PageSave } from "@/components/page-editor/PageEditor";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { createPageDraft } from "@/lib/studio/page-drafts";
import { suggestPageWords } from "@/lib/studio/helpers";
import { markUsedFromEditor } from "@/lib/studio/place";
import { pageWordsWithoutQuotes } from "@/lib/studio/sources";
import { HELPER_REFUSE, PAGE_DRAFT_REFUSE } from "@/lib/studio/words";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (lib/pages/), so the refusals and activity entries are the
 * same.
 */

const refresh = (id?: string) => {
  revalidatePath("/pages");
  if (id) {
    revalidatePath(`/pages/${id}`);
    revalidatePath(`/pages/${id}/edit`);
  }
};

export async function createPageAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    const done = await createPage(getDb(), await requireActionUser(), { name: String(form.get("name") ?? ""), starter: String(form.get("starter") ?? "signup") });
    if ("error" in done) return done;
    id = done.id;
    planNote = await addToPlan(form.get("plan"), "page", id);
  } catch (err) {
    return actionError(err, "The page could not be made. Try again.");
  }
  refresh();
  redirect(withPlanNote(`/pages/${id}/edit`, planNote));
}

/** Refused when the draft changed under it. */
export async function savePageAction(id: string, input: PageSave): Promise<ActionState & { base?: string }> {
  try {
    const by = await requireActionUser();
    const done = await updatePage(getDb(), by, id, { document: input.document, name: input.name, slug: input.slug, domainId: input.domainId, isHome: input.isHome, base: input.base });
    if ("error" in done) return done;
    // A studio draft the person used is marked used only once this save succeeded.
    if (input.studioDraftId) await markUsedFromEditor(getDb(), by, input.studioDraftId, { kind: "page", id }, "page");
    refresh(id);
    return { notice: "Saved.", base: done.draftUpdatedAt.toISOString() };
  } catch (err) {
    return actionError(err, "The page could not be saved. Try again.");
  }
}

export async function duplicatePageAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const done = await createPage(getDb(), await requireActionUser(), { fromPageId: id });
    if ("error" in done) return done;
    copy = done.id;
  } catch (err) {
    return actionError(err, "The page could not be copied. Try again.");
  }
  refresh();
  redirect(`/pages/${copy}/edit`);
}

export async function archivePageAction(id: string): Promise<ActionState> {
  try {
    const done = await archivePage(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: `${done.name} is archived.` };
  } catch (err) {
    return actionError(err, "The page could not be archived. Try again.");
  }
}

export async function restorePageAction(id: string): Promise<ActionState> {
  try {
    const done = await restorePage(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: `${done.name} is back, as a draft.` };
  } catch (err) {
    return actionError(err, "The page could not be brought back. Try again.");
  }
}

export async function makeFormForPageAction(): Promise<{ form?: FormView; facts?: FormFacts; error?: string }> {
  try {
    const db = getDb();
    const done = await createForm(db, await requireActionUser(), {}, { via: "screen" });
    if ("error" in done) return { error: done.error };
    revalidatePath("/forms");
    const [[form], [facts]] = await Promise.all([formViews(db, [done.id]), formFacts(db, [done.id])]);
    return { form, facts };
  } catch (err) {
    return { error: actionError(err, "The form could not be made. Try again.").error };
  }
}

/** Carries the fingerprint the page was drawn with: refused when the page changed since. */
export async function publishPageAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await publishPage(getDb(), await requireActionUser(), id, { via: "screen", fingerprint: String(form.get("fingerprint") ?? "") });
    if ("error" in done) return done;
    refresh(id);
    return { notice: `Version ${done.version.number} is live.` };
  } catch (err) {
    return actionError(err, "The page could not be published. Try again.");
  }
}

export async function unpublishPageAction(id: string): Promise<ActionState> {
  try {
    const done = await unpublishPage(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: done.changed ? `${done.page.name} is off the web.` : `${done.page.name} was not live.` };
  } catch (err) {
    return actionError(err, "The page could not be taken off the web. Try again.");
  }
}

/**
 * Exactly the version asked for, at the address the card drew (its fingerprint, bound when the card was drawn).
 * A person's act; no tool.
 */
export async function publishAskedAction(versionId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await publishAsked(getDb(), await requireActionUser(), versionId, { fingerprint });
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: `Version ${done.version.number} is live, as asked.` };
  } catch (err) {
    return actionError(err, "The page could not be published. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackPageAction(versionId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackPage(getDb(), await requireActionUser(), versionId, form.get("reason"));
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

/** Its document becomes the draft; nothing goes live. */
export async function restoreVersionAction(id: string, number: number): Promise<ActionState> {
  try {
    const done = await restorePageVersion(getDb(), await requireActionUser(), id, number);
    if ("error" in done) return done;
    refresh(id);
    return { notice: `Version ${number} is the draft now. Publish it when it is ready.` };
  } catch (err) {
    return actionError(err, "The version could not be brought back. Try again.");
  }
}

/** Kept for the asker alone; nothing is made a page until they say so. */
export async function draftPageAction(_prev: ActionState & AttemptAnswer, form: FormData): Promise<ActionState & AttemptAnswer> {
  const attempt = form.get("attempt") ? String(form.get("attempt")) : undefined;
  let id: string;
  try {
    const shape = String(form.get("shape_like") ?? "");
    const [kind, ref] = shape.split(":");
    const done = await createPageDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: String(form.get("brief") ?? ""),
        materialIds: form.getAll("material_id").map(String),
        sourceId: form.get("source_id") ? String(form.get("source_id")) : undefined,
        testimonialIds: form.getAll("testimonial_id").map(String),
        formId: form.get("form_id") ? String(form.get("form_id")) : undefined,
        shapeLike: kind === "starter" && ref ? { starter: ref } : kind === "page" && ref ? { page_id: ref } : undefined,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if ("error" in done) return { ...done, attempt };
    id = done.id;
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
  revalidatePath("/studio");
  redirect(`/studio/drafts/${id}`);
}

export interface BlockProposal {
  draftId: string;
  blockId: string;
  block: PageBlock;
  notes: string[];
  explanation: string;
}

/** From the page as it is open, unsaved changes and all. Kept for the asker. */
export async function draftBlockAction(pageId: string, input: { blockId: string; brief: string; materialIds?: string[]; document: PageDocument; attempt?: string }): Promise<AttemptAnswer & { error?: string; proposal?: BlockProposal }> {
  const attempt = input.attempt;
  try {
    const done = await createPageDraft(
      getDb(),
      await requireActionUser(),
      { pageId, blockId: input.blockId, brief: input.brief, materialIds: input.materialIds ?? [], currentDocument: input.document, requestId: attempt },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if ("error" in done) return { error: done.error, attempt };
    revalidatePath("/studio");
    return { attempt, proposal: { draftId: done.id, blockId: input.blockId, block: done.page!.document.blocks[0]!, notes: done.notes, explanation: done.explanation } };
  } catch (err) {
    return { ...actionError(err, "The block could not be written just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

/** It keeps nothing, so it carries no request id: each press is a new ask. */
export async function suggestPageWordsAction(input: { document: PageDocument }): Promise<{ error?: string; pairs?: Array<{ title: string; description: string }> }> {
  try {
    const open = checkPage(input.document).document;
    if (!open) return { error: PAGE_DRAFT_REFUSE.unsaved };
    const done = await suggestPageWords(getDb(), await requireActionUser(), { words: pageWordsWithoutQuotes(open) });
    if ("error" in done) return { error: done.error };
    return { pairs: done.pairs };
  } catch (err) {
    return actionError(err, HELPER_REFUSE.failed);
  }
}
