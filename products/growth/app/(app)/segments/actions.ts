"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { contactName } from "@/lib/audience/contacts";
import { archiveSegment, createSegment, freezeSegment, previewSegment, restoreSegment, updateSegment } from "@/lib/audience/segments";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

/**
 * Thin wrappers over `lib/audience/segments.ts` (the functions the segment tools run): the same rules and
 * sentences.
 */

export type SegmentFormState = ActionState<{ id?: string }>;

function refresh(id?: string) {
  revalidatePath("/segments");
  revalidatePath("/contacts");
  if (id) revalidatePath(`/segments/${id}`);
}

function rulesOf(form: FormData): unknown {
  try {
    return JSON.parse(String(form.get("rules") ?? ""));
  } catch {
    return undefined;
  }
}

export async function createSegmentAction(_prev: SegmentFormState, form: FormData): Promise<SegmentFormState> {
  try {
    const made = await createSegment(getDb(), await requireActionUser(), { name: form.get("name"), description: form.get("description"), rules: rulesOf(form) });
    if (isRefused(made)) return made;
    refresh(made.id);
    return { notice: "Segment saved.", id: made.id };
  } catch (err) {
    return actionError(err, "The segment could not be saved. Try again.");
  }
}

export async function updateSegmentAction(id: string, _prev: SegmentFormState, form: FormData): Promise<SegmentFormState> {
  try {
    const done = await updateSegment(getDb(), await requireActionUser(), id, { name: form.get("name"), description: form.get("description"), rules: rulesOf(form) });
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.changed ? "Saved." : "Nothing changed.", id };
  } catch (err) {
    return actionError(err, "The segment could not be saved. Try again.");
  }
}

export interface PreviewState {
  error?: string;
  count?: number;
  sentence?: string;
  sample?: Array<{ id: string; name: string; email: string }>;
}

/** Nothing is saved. */
export async function previewSegmentAction(rules: unknown): Promise<PreviewState> {
  return previewOf(rules, null);
}

/** A condition on Fennec's deals its maker put there counts for whoever edits the rest. */
export async function previewSegmentEditAction(segmentId: string, rules: unknown): Promise<PreviewState> {
  return previewOf(rules, segmentId);
}

async function previewOf(rules: unknown, segmentId: string | null): Promise<PreviewState> {
  try {
    const preview = await previewSegment(getDb(), rules, await requireActionUser(), { segmentId });
    if (isRefused(preview)) return preview;
    return { count: preview.count, sentence: preview.sentence, sample: preview.sample.map((c) => ({ id: c.id, name: contactName(c), email: c.email })) };
  } catch (err) {
    return actionError(err, "The contacts could not be counted. Try again.");
  }
}

export async function freezeSegmentAction(id: string, name: string): Promise<{ error?: string; id?: string; count?: number }> {
  try {
    const done = await freezeSegment(getDb(), await requireActionUser(), id, { name });
    if (isRefused(done)) return done;
    refresh(done.id);
    return { id: done.id, count: done.count };
  } catch (err) {
    return actionError(err, "The segment could not be frozen. Try again.");
  }
}

export async function archiveSegmentAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await archiveSegment(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return {};
  } catch (err) {
    return actionError(err, "The segment could not be archived. Try again.");
  }
}

export async function restoreSegmentAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await restoreSegment(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return {};
  } catch (err) {
    return actionError(err, "The segment could not be brought back. Try again.");
  }
}
