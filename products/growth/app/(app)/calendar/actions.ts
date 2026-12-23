"use server";

import { revalidatePath } from "next/cache";
import { actionError } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { instantOnDay, moveCalendarItem } from "@/lib/social/calendar";
import { onDayAt } from "@/lib/social/calendar-days";
import { zoneDate } from "@/lib/time/zones";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { createPostDraft } from "@/lib/studio/post-drafts";
import { useDraft } from "@/lib/studio/use";
import { setSeriesAbout } from "@/lib/social/series";

/** By the item's own rule, on the person's own clock. */
export async function moveCalendarItemAction(input: { kind: string; id: string; day: string; time: string; zone: string; fingerprint?: string }): Promise<{ error?: string; notice?: string; fingerprint?: string }> {
  try {
    const by = await requireActionUser();
    const when = instantOnDay(String(input.day), String(input.time), String(input.zone));
    if (isRefused(when)) return when;
    const done = await moveCalendarItem(getDb(), by, String(input.kind), String(input.id), { at: when.at, zone: input.zone, fingerprint: input.fingerprint || undefined }, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/calendar");
    const said = [when.said, done.said].filter(Boolean).join(" ");
    // The item's fingerprint as it now stands, so Undo moves back only what the person just moved.
    return { notice: `Moved to ${onDayAt(zoneDate(done.item.at, input.zone))}.${said ? ` ${said}` : ""}`, ...(done.item.fingerprint ? { fingerprint: done.item.fingerprint } : {}) };
  } catch (err) {
    return actionError(err, "It could not be moved. Try again.");
  }
}


export interface GapDraft {
  draftId: string;
  day: string;
  at: string;
  name: string;
  text: string;
  versions: Record<string, string>;
  link: string | null;
  notes: string[];
}

export type DraftGapState = { error?: string; draft?: GapDraft } & AttemptAnswer;

/** Each gap is its own ask, with its own request id. */
export async function draftGapAction(input: { seriesId: string; day: string; brief: string; materialIds: string[]; timeZone: string; againOf?: string | null; attempt?: string }): Promise<DraftGapState> {
  const attempt = input.attempt;
  try {
    const done = await createPostDraft(
      getDb(),
      await requireActionUser(),
      { seriesId: input.seriesId, day: input.day, brief: input.brief, materialIds: input.materialIds, timeZone: input.timeZone, againOf: input.againOf || undefined, requestId: attempt },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { error: done.error, attempt };
    const t = done.target;
    const p = done.post!;
    revalidatePath("/studio");
    return {
      attempt,
      draft: { draftId: done.id, day: t.place === "series_gap" ? t.day : input.day, at: t.place === "series_gap" ? t.at : "", name: done.name, text: p.text, versions: Object.fromEntries(Object.entries(p.versions).map(([k, v]) => [k, v ?? ""])), link: p.link, notes: done.notes },
    };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

export async function useGapDraftAction(draftId: string): Promise<{ error?: string; postId?: string }> {
  try {
    const done = await useDraft(getDb(), await requireActionUser(), draftId, { as: "series_post" });
    if (isRefused(done)) return done;
    revalidatePath("/calendar");
    revalidatePath("/studio");
    return { postId: done.target.id };
  } catch (err) {
    return actionError(err, "The draft could not be used just now. Try again.");
  }
}

export async function saveSeriesAboutAction(seriesId: string, about: string): Promise<{ error?: string; notice?: string }> {
  try {
    const done = await setSeriesAbout(getDb(), await requireActionUser(), seriesId, about);
    if (isRefused(done)) return done;
    revalidatePath("/calendar");
    return { notice: "Kept for the series." };
  } catch (err) {
    return actionError(err, "It could not be kept just now. Try again.");
  }
}
