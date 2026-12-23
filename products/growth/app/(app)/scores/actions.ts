"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { ScoreModel } from "@/lib/scoring/model";
import type { Problems } from "@/lib/scoring/rules";
import { answerScoreAsk, discardScoreDraft, publishScoreRules, turnScoringOff, updateScoreRules } from "@/lib/scoring/rules";
import { keptPreview, previewDraft, previewWords } from "@/lib/scoring/preview";
import { starterOf } from "@/lib/scoring/starters";
import { EDITOR_COPY } from "@/lib/scoring/words";

/** A screen's publish is a person's, so it is never held; deciding a tool's ask is a manager's. */

const refresh = () => {
  revalidatePath("/scores");
  revalidatePath("/", "layout");
};

export type DraftState = ActionState & { revision?: number; problems?: Problems; model?: ScoreModel };

export async function updateScoreRulesAction(input: { model?: unknown; rule?: unknown; remove?: boolean; revision?: number }): Promise<DraftState> {
  try {
    const done = await updateScoreRules(getDb(), await requireActionUser(), input);
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Saved.", revision: done.revision, problems: done.problems, model: done.model };
  } catch (err) {
    return actionError(err, "The rules could not be saved. Try again.");
  }
}

export async function startScoringAction(key: string): Promise<DraftState> {
  const starter = starterOf(key);
  if (!starter) return { error: "No starter has that name." };
  return updateScoreRulesAction({ model: starter.model });
}

/** The preview kept within the hour, or one worked out now. */
export async function previewScoreRulesAction(rescoreDays: number): Promise<ActionState & { lines?: string[] }> {
  try {
    await requireActionUser();
    const days = Number(rescoreDays) || 0;
    const preview = (await keptPreview(getDb(), days)) ?? (await previewDraft(getDb(), days));
    if (!preview) return { error: "What changes could not be worked out just now: try again in a moment." };
    return { lines: previewWords(preview) };
  } catch (err) {
    return actionError(err, "What changes could not be worked out. Try again.");
  }
}

export async function discardScoreDraftAction(revision: number): Promise<ActionState> {
  try {
    const done = await discardScoreDraft(getDb(), await requireActionUser(), revision);
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Draft discarded." };
  } catch (err) {
    return actionError(err, "The draft could not be discarded. Try again.");
  }
}

export async function publishScoreRulesAction(input: { revision: number; rescore_days: number }): Promise<ActionState> {
  try {
    const done = await publishScoreRules(getDb(), await requireActionUser(), input, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: "published" in done ? EDITOR_COPY.published(done.published) : EDITOR_COPY.asked };
  } catch (err) {
    return actionError(err, "The rules could not be published. Try again.");
  }
}

/** Release publishes the draft they saw; Send back keeps it. */
export async function answerScoreAskAction(release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await answerScoreAsk(getDb(), await requireActionUser(), release ? { release: true, fingerprint } : { sendBack: form.get("reason") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: "published" in done ? EDITOR_COPY.published(done.published) : "Sent back." };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}

export async function turnScoringOffAction(): Promise<ActionState> {
  try {
    const done = await turnScoringOff(getDb(), await requireActionUser());
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Scoring is off." };
  } catch (err) {
    return actionError(err, "Scoring could not be turned off. Try again.");
  }
}
