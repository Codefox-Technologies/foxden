"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import type { RecipientOutcome } from "@/lib/campaigns/results";
import { getDb } from "@/lib/db/client";
import type { EmailDocument } from "@/lib/design/document";
import { draftEmail } from "@/lib/design/draft";
import { archiveJourney, leaveOutHeld, letInHeld, pauseJourney, removeFromJourney, resumeJourney } from "@/lib/journeys/control";
import { createJourney, discardDraft, duplicateJourney, keepJourneyPath, sendJourneyEmailTest, updateJourney, updateJourneyEmail, type Saved } from "@/lib/journeys/drafts";
import { publishJourney, releaseWaitingJourney, sendBackJourney, startJourney } from "@/lib/journeys/release";
import { segmentOfJourneyStep } from "@/lib/journeys/results";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import { createDraft } from "@/lib/studio/drafts";
import { useDraft } from "@/lib/studio/use";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { markUsedFromEditor } from "@/lib/studio/place";
import type { StudioEmailDraft } from "@/components/studio/StudioEmailDrawer";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (lib/journeys/), so the refusals and activity entries are the
 * same. Letting an ask go, sending it back and letting held people in are a person's clicks here, with no tool.
 */

const where = (id: string) => `/journeys/${id}`;
const refresh = (id: string) => {
  revalidatePath(where(id));
  revalidatePath("/journeys");
};

export interface SaveState extends ActionState {
  revision?: number;
  problems?: Array<{ level: "fix" | "advice"; sentence: string; stepId?: string }>;
}

const saved = (s: Saved, notice = "Saved."): SaveState => ({ notice, revision: s.version.revision, problems: s.problems });

export async function createJourneyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    const made = await createJourney(getDb(), await requireActionUser(), {
      starter: form.get("starter") ?? undefined,
      name: form.get("name") ?? undefined,
      topicId: form.get("topicId") ?? undefined,
      senderId: form.get("senderId") ?? undefined,
      timeZone: form.get("timeZone") ?? undefined,
    });
    if ("error" in made) return made;
    id = made.id;
    planNote = await addToPlan(form.get("plan"), "journey", id);
  } catch (err) {
    return actionError(err, "The journey could not be made. Try again.");
  }
  revalidatePath("/journeys");
  redirect(withPlanNote(`${where(id)}/edit`, planNote));
}

export async function duplicateJourneyAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const made = await duplicateJourney(getDb(), await requireActionUser(), id);
    if ("error" in made) return made;
    copy = made.id;
  } catch (err) {
    return actionError(err, "The journey could not be copied. Try again.");
  }
  revalidatePath("/journeys");
  redirect(`${where(copy)}/edit`);
}

/** Carries the revision the editor was drawn with. */
export async function saveJourneyAction(id: string, input: { revision: number; name?: string; description?: string; definition?: unknown }): Promise<SaveState> {
  try {
    const done = await updateJourney(getDb(), await requireActionUser(), id, input);
    if ("error" in done) return done;
    refresh(id);
    return saved(done);
  } catch (err) {
    return actionError(err, "The journey could not be saved. Try again.");
  }
}

export async function saveJourneyEmailAction(id: string, stepId: string, input: { revision: number; document: EmailDocument; name?: string; subject?: string; studioDraftId?: string }): Promise<SaveState> {
  try {
    const by = await requireActionUser();
    const done = await updateJourneyEmail(getDb(), by, id, stepId, { revision: input.revision, document: input.document, label: input.name, subject: input.subject });
    if ("error" in done) return done;
    // A studio draft the person used is marked used only once this save succeeded.
    if (input.studioDraftId) await markUsedFromEditor(getDb(), by, input.studioDraftId, { kind: "journey_email", id, step_id: stepId }, "email");
    refresh(id);
    return saved(done);
  } catch (err) {
    return actionError(err, "The email could not be saved. Try again.");
  }
}

export async function sendJourneyTestAction(id: string, stepId: string, input: { document?: EmailDocument; senderId?: string; show?: string[] | "every"; asContactId?: string }): Promise<ActionState> {
  try {
    const done = await sendJourneyEmailTest(getDb(), await requireActionUser(), id, stepId, input);
    if ("error" in done) return done;
    return { notice: done.outcome === "captured" ? `The test went to this server's test mailbox, as ${done.to}.` : `A test is on its way to ${done.to}, from ${done.sender.email}.` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function draftJourneyEmailAction(input: { notes: string; tone: string }): Promise<ActionState & { document?: EmailDocument; notes?: string[] }> {
  try {
    const done = await draftEmail(getDb(), await requireActionUser(), input);
    if ("error" in done) return done;
    return { document: done.document, notes: done.notes };
  } catch (err) {
    return actionError(err, "The draft could not be made. Try again in a minute.");
  }
}

/** The fingerprint and the number who would enter that the page was drawn with ride in the form. */
export async function startJourneyAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await startJourney(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), entrants: form.get("entrants") ?? undefined, via: "screen" });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The journey could not be started. Try again.");
  }
  refresh(id);
  redirect(where(id));
}

export async function publishJourneyAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await publishJourney(getDb(), await requireActionUser(), id, {
      fingerprint: form.get("fingerprint"),
      entrants: form.get("entrants") ?? undefined,
      move: form.get("move") ?? undefined,
      via: "screen",
    });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The change could not be published. Try again.");
  }
  refresh(id);
  redirect(where(id));
}

/** It drafts the change, then opens the editor where it is published. */
export async function keepPathAction(id: string, stepId: string, path: "a" | "b"): Promise<ActionState> {
  try {
    const done = await keepJourneyPath(getDb(), await requireActionUser(), id, stepId, path);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The change could not be drafted. Try again.");
  }
  refresh(id);
  redirect(`${where(id)}/edit`);
}

export async function discardJourneyDraftAction(id: string): Promise<ActionState> {
  try {
    const done = await discardDraft(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The change could not be discarded. Try again.");
  }
  refresh(id);
  redirect(where(id));
}

export async function pauseJourneyAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseJourney(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: done.changed ? "Paused. Nothing moves and nobody enters until a person resumes it." : "It is paused already: nothing moves until a person resumes it." };
  } catch (err) {
    return actionError(err, "The journey could not be paused. Try again.");
  }
}

export async function resumeJourneyAction(id: string): Promise<ActionState> {
  try {
    const done = await resumeJourney(getDb(), await requireActionUser(), id, { via: "screen" });
    if ("error" in done) return done;
    refresh(id);
    return { notice: "Resumed." };
  } catch (err) {
    return actionError(err, "The journey could not be resumed. Try again.");
  }
}

export async function archiveJourneyAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveJourney(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh(id);
    return { notice: done.ended ? `Archived. ${done.ended === 1 ? "1 person" : `${done.ended} people`} in it left it.` : "Archived." };
  } catch (err) {
    return actionError(err, "The journey could not be archived. Try again.");
  }
}

export async function removeFromJourneyAction(id: string, contactIds: string[]): Promise<ActionState> {
  try {
    const done = await removeFromJourney(getDb(), await requireActionUser(), id, contactIds);
    if ("error" in done) return done;
    refresh(id);
    return { notice: done.removed === 1 ? "Taken out of the journey." : `${done.removed} taken out of the journey.` };
  } catch (err) {
    return actionError(err, "They could not be taken out. Try again.");
  }
}

export async function leaveOutHeldAction(id: string, contactIds?: string[]): Promise<ActionState> {
  try {
    const done = await leaveOutHeld(getDb(), await requireActionUser(), id, contactIds);
    if ("error" in done) return done;
    refresh(id);
    return { notice: done.leftOut === 1 ? "Left out." : `${done.leftOut} left out.` };
  } catch (err) {
    return actionError(err, "They could not be left out. Try again.");
  }
}

/**
 * The number the page showed and the person confirmed (`count`), or the people picked on the list
 * (`contactIds`). Whoever was held after they looked stays held, and the notice says so.
 */
export async function letInHeldAction(id: string, pick: { count?: number; contactIds?: string[] }): Promise<ActionState> {
  try {
    const done = await letInHeld(getDb(), await requireActionUser(), id, pick.contactIds ? { contacts: pick.contactIds } : { count: pick.count });
    if ("error" in done) return done;
    refresh(id);
    const went = done.letIn === 1 ? "1 let in: they start at the first step." : `${done.letIn} let in: they start at the first step.`;
    const rest = !done.stillHeld ? "" : pick.contactIds ? ` ${done.stillHeld} more still wait.` : ` ${done.stillHeld} more wait, held after you looked: they stay held.`;
    return { notice: went + rest };
  } catch (err) {
    return actionError(err, "They could not be let in. Try again.");
  }
}

/** The fingerprint and the number who would enter that were drawn ride in the form. */
export async function releaseJourneyInPlaceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await releaseWaitingJourney(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), entrants: form.get("entrants") ?? undefined, move: form.get("move") ?? undefined });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be let go. Try again.");
  }
  refresh(id);
  revalidatePath("/");
  return { notice: "Released." };
}

export async function sendBackJourneyAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackJourney(getDb(), await requireActionUser(), id, form.get("reason"));
    if ("error" in done) return done;
    refresh(id);
    return { notice: "Sent back to draft, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

export async function segmentOfJourneyStepAction(id: string, stepId: string, outcome: RecipientOutcome, version?: number): Promise<ActionState & { segmentId?: string }> {
  let made: { id: string };
  try {
    const done = await segmentOfJourneyStep(getDb(), await requireActionUser(), id, stepId, outcome, { version: version ?? null });
    if ("error" in done) return done;
    made = done;
  } catch (err) {
    return actionError(err, "The segment could not be made. Try again.");
  }
  revalidatePath("/segments");
  redirect(`/segments/${made.id}`);
}

export async function draftJourneyStudioAction(id: string, stepId: string, input: { brief: string; materialIds?: string[]; testimonialIds?: string[]; attempt?: string }): Promise<AttemptAnswer & { error?: string; draft?: StudioEmailDraft }> {
  const attempt = input.attempt;
  try {
    const done = await createDraft(getDb(), await requireActionUser(), { journeyId: id, stepId, brief: input.brief, materialIds: input.materialIds ?? [], testimonialIds: input.testimonialIds ?? [], requestId: attempt }, { via: "screen", presence: await screenPresence() });
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if ("error" in done) return { error: done.error, attempt };
    return { attempt, draft: { id: done.id, document: done.document!, subjects: done.subjects, notes: done.notes } };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

/**
 * Carries the revision the drawer holds and answers the journey's revision after it, for the drawer's next Use
 * it.
 */
export async function useJourneyDraftAction(draftId: string, revision: number): Promise<{ error?: string; revision?: number }> {
  try {
    const done = await useDraft(getDb(), await requireActionUser(), draftId, { as: "journey_email", revision, subjectIndex: 1 });
    if ("error" in done) return done;
    const j = await journeyWithVersions(getDb(), done.target.id);
    refresh(done.target.id);
    revalidatePath("/studio");
    return { revision: j ? workingVersion(j)?.revision : undefined };
  } catch (err) {
    return actionError(err, "The draft could not be used just now. Try again.");
  }
}
