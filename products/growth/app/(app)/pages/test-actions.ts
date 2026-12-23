"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { PageSave } from "@/components/page-editor/PageEditor";
import {
  createPageTest,
  endPageTest,
  promotePageTestVariant,
  releasePageTestAsk,
  removePageTestVariant,
  sendBackPageTestAsk,
  startPageTest,
  undoPageTestPromotion,
  updatePageTest,
  updatePageTestVariant,
} from "@/lib/pages/tests";

/**
 * Each is one call to the function a tool calls (`lib/pages/tests.ts`). A waiting ask's two answers are a
 * person's alone.
 */

const refresh = (pageId: string) => {
  revalidatePath(`/pages/${pageId}`);
  revalidatePath(`/pages/${pageId}/edit`);
  revalidatePath("/pages");
};

export async function createPageTestAction(pageId: string): Promise<ActionState> {
  try {
    const done = await createPageTest(getDb(), await requireActionUser(), pageId);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The test could not be made. Try again.");
  }
  refresh(pageId);
  redirect(`/pages/${pageId}/edit?variant=B`);
}

/** A's draft is the page's own, saved by the page's Save. */
export async function saveVariantAction(testId: string, letter: string, input: PageSave): Promise<ActionState & { base?: string }> {
  try {
    const done = await updatePageTestVariant(getDb(), await requireActionUser(), testId, letter, { document: input.document });
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: "Saved.", base: done.variants.find((v) => v.letter === letter)?.updatedAt.toISOString() };
  } catch (err) {
    return actionError(err, "The variant could not be saved. Try again.");
  }
}

export async function addVariantAction(testId: string, letter: string): Promise<ActionState> {
  let pageId: string;
  try {
    const done = await updatePageTestVariant(getDb(), await requireActionUser(), testId, letter, {});
    if ("error" in done) return done;
    pageId = done.page.id;
  } catch (err) {
    return actionError(err, "The variant could not be added. Try again.");
  }
  refresh(pageId);
  redirect(`/pages/${pageId}/edit?variant=${letter}`);
}

/** C or D, the last. */
export async function removeVariantAction(testId: string, letter: string): Promise<ActionState> {
  let pageId: string;
  try {
    const done = await removePageTestVariant(getDb(), await requireActionUser(), testId, letter);
    if ("error" in done) return done;
    pageId = done.page.id;
  } catch (err) {
    return actionError(err, "The variant could not be taken out. Try again.");
  }
  refresh(pageId);
  redirect(`/pages/${pageId}/edit?variant=B`);
}

/** Every weight at once. */
export async function updatePageTestAction(testId: string, input: { weights?: Record<string, number>; autoPromote?: boolean; name?: string }): Promise<ActionState> {
  try {
    const done = await updatePageTest(getDb(), await requireActionUser(), testId, input, "screen");
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: input.weights ? "The split is saved." : input.autoPromote !== undefined ? (input.autoPromote ? "The clear leader will become the page by itself." : "The result will stay a finding: a person makes a variant the page.") : "Saved." };
  } catch (err) {
    return actionError(err, "The test could not be changed. Try again.");
  }
}

/** Carries the fingerprint of what the dialog drew. */
export async function startPageTestAction(testId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await startPageTest(getDb(), await requireActionUser(), testId, { via: "screen", fingerprint });
    if ("error" in done) return done;
    refresh(done.view.page.id);
    return { notice: done.outcome === "asked" ? "It waits for a person." : "The test is running: visitors are split between the variants." };
  } catch (err) {
    return actionError(err, "The test could not start. Try again.");
  }
}

/** The page stays as it stands. Never held. */
export async function endPageTestAction(testId: string): Promise<ActionState> {
  try {
    const done = await endPageTest(getDb(), await requireActionUser(), testId);
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: "The test has ended. The page is as it was." };
  } catch (err) {
    return actionError(err, "The test could not be ended. Try again.");
  }
}

/** Carries the fingerprint of what the dialog drew. */
export async function promoteVariantAction(testId: string, letter: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await promotePageTestVariant(getDb(), await requireActionUser(), testId, letter, { via: "screen", fingerprint });
    if ("error" in done) return done;
    refresh(done.view.page.id);
    return { notice: done.outcome === "asked" ? "It waits for a person." : `${letter} is the page now. The page it replaced is in its versions.` };
  } catch (err) {
    return actionError(err, "It could not be made the page. Try again.");
  }
}

export async function undoPromotionAction(testId: string): Promise<ActionState> {
  try {
    const done = await undoPageTestPromotion(getDb(), await requireActionUser(), testId, "screen");
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: "The page is back as it was before." };
  } catch (err) {
    return actionError(err, "It could not be undone. Try again.");
  }
}

/** Exactly what was asked, bound to what the card drew. A person's act; no tool. */
export async function releaseTestAskAction(testId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releasePageTestAsk(getDb(), await requireActionUser(), testId, { fingerprint });
    if ("error" in done) return done;
    refresh(done.view.page.id);
    return { notice: done.outcome === "started" ? "The test is running, as asked." : "It is the page now, as asked." };
  } catch (err) {
    return actionError(err, "It could not be released. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackTestAskAction(testId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackPageTestAsk(getDb(), await requireActionUser(), testId, form.get("reason"));
    if ("error" in done) return done;
    refresh(done.page.id);
    return { notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}
