"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkSequence } from "@/lib/outbound/check";
import { draftFirstLines, type DraftedLine, type LineInput } from "@/lib/outbound/ai/lines";
import { addToSequence, previewEnrolment, pauseEnrolment, recordOutcome, releaseEnrolments, removeFromSequence, resumeEnrolment, sendBackEnrolments, stopEnrolment, type EnrolmentOutcome } from "@/lib/outbound/enrol";
import { sendInDoubtAgain, skipStep } from "@/lib/outbound/engine/doubt";
import { completeTask } from "@/lib/outbound/tasks";
import { archiveSequence, pauseSequence, publishSequence, releaseWaitingSequence, resumeSequence, sendBackSequence, startSequence } from "@/lib/outbound/release";
import type { VariantKey } from "@/lib/outbound/definition";
import { createSequence, discardSequenceDraft, duplicateSequence, keepOnlyVersion, updateSequence } from "@/lib/outbound/sequences";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (`lib/outbound/`), so the refusals and activity entries are the
 * same. Letting an ask go, sending it back, and letting waiting people in are a person's clicks here, with no
 * tool.
 */

const where = (id: string) => `/outreach/${id}`;
const refresh = (id: string) => {
  revalidatePath(where(id));
  revalidatePath(`${where(id)}/edit`);
  revalidatePath("/outreach");
};

export interface SequenceSaveState extends ActionState {
  revision?: number;
  fingerprint?: string;
  blocking?: string[];
  advice?: string[];
}

export async function createSequenceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    const made = await createSequence(getDb(), await requireActionUser(), { starter: form.get("starter") ?? undefined, name: form.get("name") ?? undefined, timeZone: form.get("timeZone") ?? undefined });
    if ("error" in made) return made;
    id = made.id;
    planNote = await addToPlan(form.get("plan"), "sequence", id);
  } catch (err) {
    return actionError(err, "The sequence could not be made. Try again.");
  }
  revalidatePath("/outreach");
  redirect(withPlanNote(`${where(id)}/edit`, planNote));
}

export async function duplicateSequenceAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const made = await duplicateSequence(getDb(), await requireActionUser(), id);
    if ("error" in made) return made;
    copy = made.id;
  } catch (err) {
    return actionError(err, "The sequence could not be copied. Try again.");
  }
  revalidatePath("/outreach");
  redirect(`${where(copy)}/edit`);
}

/** Carries the revision the editor was drawn with. */
export async function saveSequenceAction(
  id: string,
  input: { revision: number; name?: string; description?: string; definition?: unknown; dailyNew?: number; ruleEntries?: boolean; timeZone?: string },
): Promise<SequenceSaveState> {
  try {
    const done = await updateSequence(getDb(), await requireActionUser(), id, { ...input, via: "screen" });
    if ("error" in done) return done;
    const check = await checkSequence(getDb(), done.version.definition);
    refresh(id);
    return { notice: "Saved.", revision: done.version.revision, fingerprint: done.version.fingerprint, blocking: check.blocking.map((p) => p.sentence), advice: check.advice.map((p) => p.sentence) };
  } catch (err) {
    return actionError(err, "The sequence could not be saved. Try again.");
  }
}

export async function keepOnlyVersionAction(id: string, stepId: string, key: VariantKey): Promise<ActionState> {
  try {
    const done = await keepOnlyVersion(getDb(), await requireActionUser(), id, stepId, key, "screen");
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The draft could not be made. Try again.");
  }
  refresh(id);
  redirect(`${where(id)}/edit`);
}

export async function discardSequenceDraftAction(id: string): Promise<ActionState> {
  try {
    const done = await discardSequenceDraft(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The change could not be thrown away. Try again.");
  }
  refresh(id);
  return { notice: "Thrown away: the live version runs on." };
}

/** Against the version print the person was shown. */
export async function startSequenceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await startSequence(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), via: "screen" });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The sequence could not start. Try again.");
  }
  refresh(id);
  redirect(where(id));
}

/** Against the version print the person was shown. */
export async function publishSequenceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await publishSequence(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), via: "screen" });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The change could not be published. Try again.");
  }
  refresh(id);
  redirect(where(id));
}

/** A person's, against the print drawn on the sequence's page. */
export async function releaseWaitingSequenceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await releaseWaitingSequence(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), settings: { dailyNew: form.get("dailyNew"), ruleEntries: form.get("ruleEntries") } });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be let go. Try again.");
  }
  refresh(id);
  return { notice: "Let go: the sequence is live." };
}

export async function sendBackSequenceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackSequence(getDb(), await requireActionUser(), id, form.get("note"));
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
  refresh(id);
  return { notice: "Sent back as a draft, with your note." };
}

export async function pauseSequenceAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseSequence(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The sequence could not be paused. Try again.");
  }
  refresh(id);
  return { notice: "Paused: nothing more is sent until it is resumed." };
}

export async function resumeSequenceAction(id: string): Promise<ActionState> {
  try {
    const done = await resumeSequence(getDb(), await requireActionUser(), id, "screen");
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The sequence could not be resumed. Try again.");
  }
  refresh(id);
  return { notice: "Resumed." };
}

export async function archiveSequenceAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveSequence(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The sequence could not be archived. Try again.");
  }
  refresh(id);
  redirect("/outreach");
}

/** Carries the batch print of the Check and Lines stages the page drew. */
export async function addPeopleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  let added: string;
  try {
    const who = form.getAll("contact_id").map(String).filter(Boolean);
    const lines: Record<string, Record<string, string>> = {};
    for (const [key, value] of form.entries()) {
      const m = /^line\[([^]+)\]\[([^\]]+)\]$/.exec(key);
      if (m && typeof value === "string" && value.trim()) (lines[m[1]!] ??= {})[m[2]!] = value;
    }
    const done = await addToSequence(getDb(), await requireActionUser(), id, who.map((contactId) => ({ contactId, ...(lines[contactId] ? { lines: lines[contactId]! } : {}) })), "screen", { batchPrint: form.get("batch_print") });
    if ("error" in done) return done;
    revalidatePath(where(id));
    added = `added=${done.entered}&waiting=${done.waiting}&left=${done.leftOut}`;
  } catch (err) {
    return actionError(err, "The people could not be added. Try again.");
  }
  // Away from the Add page: read again there, everyone just added would be listed as left out, "already in" it.
  redirect(`${where(id)}?${added}`);
}

/** Nothing is added or sent by asking; the lines go only with Add. */
export async function draftLinesAction(sequenceId: string, contactIds: string[]): Promise<ActionState & { lines?: DraftedLine[] }> {
  try {
    const by = await requireActionUser();
    // Each person's basis as admission reads it now (a line on a cold basis may not speak of a past talk).
    const drawn = await previewEnrolment(getDb(), sequenceId, contactIds.map(String));
    if ("error" in drawn) return drawn;
    const people = drawn.people.filter((p) => p.in).map((p) => ({ contactId: p.contactId, basis: (p.basis ?? "cold") as LineInput["basis"] }));
    const done = await draftFirstLines(getDb(), by, { sequenceId, people });
    if ("error" in done) return done;
    const written = done.filter((l) => l.line).length;
    return { notice: written === done.length ? "A line for each person is in their box. Read each before you add them." : `${written} of ${done.length} lines came back; the rest say why.`, lines: done };
  } catch (err) {
    return actionError(err, "No lines came back. Try again, or write them yourself.");
  }
}

/**
 * Against the prints the panel drew: everyone drawn (`drew` ids and the batch print), or one row (its own
 * print).
 */
export async function releasePeopleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  try {
    const batch = String(form.get("batch_print") ?? "");
    const drew = form.getAll("drew").map(String).filter(Boolean);
    const one = form.get("one_id");
    const onePrint = form.get("one_print");
    const picks = typeof one === "string" && one && typeof onePrint === "string" ? [{ id: one, print: onePrint }] : null;
    const done = await releaseEnrolments(getDb(), await requireActionUser(), id, picks ?? { all: batch, ...(drew.length ? { drew } : {}) });
    // Refused or not, the page draws again what goes now: a person refused stale sees what changed and lets that
    // in.
    revalidatePath(where(id));
    if ("error" in done) return done;
    return { notice: [done.released === 1 ? "1 person is in." : `${done.released} people are in.`, ...done.heldForLess.map((h) => h.why), ...done.stale.map((s) => s.why)].join(" ") || "Nobody was let in." };
  } catch (err) {
    return actionError(err, "They could not be let in. Try again.");
  }
}

export async function sendBackPeopleAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  try {
    const picks = form.getAll("enrolment_id").map(String).filter(Boolean);
    const done = await sendBackEnrolments(getDb(), await requireActionUser(), picks, (form.get("note") as string) || null);
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: done.sentBack === 1 ? "Sent 1 person back, with your note." : `Sent ${done.sentBack} people back, with your note.` };
  } catch (err) {
    return actionError(err, "They could not be sent back. Try again.");
  }
}

/** Anyone may use these (stop, pause, take out), and none is held. */
async function personDoor(form: FormData, run: (enrolmentId: string) => Promise<{ error: string } | object>, notice: string, failed: string): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  try {
    const done = await run(String(form.get("enrolment_id") ?? ""));
    if ("error" in done) return done as ActionState;
  } catch (err) {
    return actionError(err, failed);
  }
  if (id) revalidatePath(where(id));
  revalidatePath("/outreach");
  return { notice };
}

export async function stopEnrolmentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await requireActionUser();
  return personDoor(form, (e) => stopEnrolment(getDb(), by, e, "screen"), "Stopped: nothing more is sent to them.", "Their sequence could not be stopped. Try again.");
}

export async function pauseEnrolmentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await requireActionUser();
  return personDoor(form, (e) => pauseEnrolment(getDb(), by, e), "Paused: nothing goes to them until someone resumes it.", "Their sequence could not be paused. Try again.");
}

export async function resumeEnrolmentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await requireActionUser();
  return personDoor(form, (e) => resumeEnrolment(getDb(), by, e, "screen"), "Resumed: their next step goes when it falls due.", "Their sequence could not be resumed. Try again.");
}

export async function completeTaskAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await completeTask(getDb(), await requireActionUser(), String(form.get("step_id") ?? ""), "screen");
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be marked done. Try again.");
  }
  revalidatePath("/outreach");
  return { notice: "Done: they move on to their next step." };
}

export async function skipStepAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  try {
    const done = await skipStep(getDb(), await requireActionUser(), String(form.get("step_id") ?? ""));
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be skipped. Try again.");
  }
  revalidatePath("/outreach");
  if (id) revalidatePath(where(id));
  return { notice: "Skipped: they move on to their next step." };
}

/** An email the engine could not tell went: a person's decision only. */
export async function sendInDoubtAgainAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const id = String(form.get("sequence_id") ?? "");
  try {
    const done = await sendInDoubtAgain(getDb(), await requireActionUser(), String(form.get("step_id") ?? ""));
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be sent again. Try again.");
  }
  revalidatePath(where(id));
  return { notice: "It goes again in their next window, with the same Message-ID." };
}

export async function recordOutcomeAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await requireActionUser();
  const outcome = String(form.get("outcome") ?? "") as EnrolmentOutcome;
  if (!["replied_linkedin", "replied_other", "booked", "connected_linkedin"].includes(outcome)) return { error: "Say what happened." };
  return personDoor(form, (e) => recordOutcome(getDb(), by, e, outcome, "screen"), outcome === "connected_linkedin" ? "Recorded." : "Recorded: their sequence stops.", "What happened could not be recorded. Try again.");
}
