"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { inputOfDraft, previewDraft } from "@/lib/reports/builder";
import type { Answer } from "@/lib/reports/query";
import { addReport, archiveReport, updateReport } from "@/lib/reports/reports";
import { screenWords } from "@/lib/reports/words";

/** No tool names, no raw operator ids. */
const plain = (r: { error: string }) => ({ error: screenWords(r.error) });

/** One JSON field, read as `add_report` reads a definition. */
const draftOf = (form: FormData): unknown => {
  try {
    return JSON.parse(String(form.get("draft") ?? "null"));
  } catch {
    return null;
  }
};

export async function addReportAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const input = inputOfDraft(draftOf(form));
    if (isRefused(input)) return plain(input);
    const done = await addReport(getDb(), await requireActionUser(), input);
    if (isRefused(done)) return plain(done);
    id = done.id;
  } catch (err) {
    return actionError(err, "The report could not be saved. Try again.");
  }
  revalidatePath("/results/reports");
  redirect(`/results/reports/${id}`);
}

/** Carries the fingerprint the page was drawn from. */
export async function updateReportAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = inputOfDraft(draftOf(form));
    if (isRefused(input)) return plain(input);
    const done = await updateReport(getDb(), await requireActionUser(), id, input, fingerprint);
    if (isRefused(done)) return plain(done);
  } catch (err) {
    return actionError(err, "The report could not be changed. Try again.");
  }
  revalidatePath("/results/reports");
  redirect(`/results/reports/${id}`);
}

export async function archiveReportAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveReport(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return plain(done);
  } catch (err) {
    return actionError(err, "The report could not be archived. Try again.");
  }
  revalidatePath("/results/reports");
  redirect("/results/reports");
}

/** Nothing is saved. */
export async function previewReportAction(draft: unknown): Promise<Answer | { error: string }> {
  try {
    const a = await previewDraft(getDb(), await requireActionUser(), draft);
    return "error" in a ? plain(a) : a;
  } catch (err) {
    return { error: actionError(err, "The preview could not be worked out. Try again.").error ?? "The preview could not be worked out." };
  }
}
