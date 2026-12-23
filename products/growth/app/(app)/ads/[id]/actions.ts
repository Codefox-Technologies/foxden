"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { letInHeld } from "@/lib/paid/held";
import { acceptGuardedSize, pauseAudience, releaseAsk, resumeAudience, sendBackAsk, startAudience } from "@/lib/paid/release";
import { removeAudience, syncNow } from "@/lib/paid/sync";

const refresh = (id: string) => {
  revalidatePath("/ads");
  revalidatePath(`/ads/${id}`);
  revalidatePath("/");
};

export async function startAudienceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await startAudience(getDb(), await requireActionUser(), id, { fingerprint: form.get("fingerprint"), note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.sentence };
  } catch (err) {
    return actionError(err, "It could not be started. Try again.");
  }
}

/** An ask's Release: a person's, carrying the fingerprint the page showed. No tool releases an ask. */
export async function releaseAudienceAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseAsk(getDb(), await requireActionUser(), id, fingerprint);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Released. It syncs now." };
  } catch (err) {
    return actionError(err, "It could not be released. Try again.");
  }
}

export async function sendBackAudienceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackAsk(getDb(), await requireActionUser(), id, form.get("reason"));
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

/** Never held. */
export async function pauseAudienceAction(id: string): Promise<ActionState> {
  try {
    const done = await pauseAudience(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: "Paused: no more syncs. The platforms keep the lists as they stand." };
  } catch (err) {
    return actionError(err, "It could not be paused. Try again.");
  }
}

export async function resumeAudienceAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await resumeAudience(getDb(), await requireActionUser(), id, { note: form.get("note") }, "screen");
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.sentence };
  } catch (err) {
    return actionError(err, "It could not be resumed. Try again.");
  }
}

/** Exactly the size the page showed. A person's only. */
export async function acceptGuardedSizeAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await acceptGuardedSize(getDb(), await requireActionUser(), id, form.get("count"));
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: `Accepted: ${done.accepted.toLocaleString("en-GB")} people. Resume it to send them.` };
  } catch (err) {
    return actionError(err, "The new size could not be accepted. Try again.");
  }
}

/** Exactly the people counted, and who they were, when the button was drawn. A person's only. */
export async function letInHeldAction(id: string, look: { count?: number; digest?: string }): Promise<ActionState> {
  try {
    const done = await letInHeld(getDb(), await requireActionUser(), id, look);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: `${done.letIn === 1 ? "1 person" : `${done.letIn} people`} let in: they go at the next sync.${done.stillHeld ? ` ${done.stillHeld} held after you looked stay held.` : ""}` };
  } catch (err) {
    return actionError(err, "They could not be let in. Try again.");
  }
}

/** Only what was released, sooner. */
export async function syncNowAction(id: string): Promise<ActionState> {
  try {
    await requireActionUser();
    const done = await syncNow(getDb(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.queued.length === 1 ? "Syncing now." : `Syncing ${done.queued.length} destinations now.` };
  } catch (err) {
    return actionError(err, "It could not be synced. Try again.");
  }
}

/** Stopping is never held. */
export async function removeAudienceAction(id: string, accountId: string | null): Promise<ActionState> {
  try {
    const done = await removeAudience(getDb(), await requireActionUser(), id, accountId);
    if (isRefused(done)) return done;
    refresh(id);
    return { ok: true, notice: done.archived ? "Removed: it was never sent." : "Removing: the lists go from the platforms now." };
  } catch (err) {
    return actionError(err, "It could not be removed. Try again.");
  }
}
