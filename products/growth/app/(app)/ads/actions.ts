"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createAudience, previewAudience, updateAudience, type AudienceInput, type AudiencePreview } from "@/lib/paid/audiences";

export interface AudienceDraftInput {
  name: string;
  segmentId: string;
  kind: "people" | "companies";
  accountIds: string[];
  sendNames: boolean;
}

const inputOf = (d: AudienceDraftInput): AudienceInput => ({ name: d.name, segmentId: d.segmentId, kind: d.kind, accountIds: d.accountIds, sendNames: d.sendNames });

export async function previewAudienceAction(d: Pick<AudienceDraftInput, "segmentId" | "kind" | "accountIds"> & { audienceId?: string | null }): Promise<{ story?: AudiencePreview; error?: string }> {
  try {
    await requireActionUser();
    const story = await previewAudience(getDb(), { segmentId: d.segmentId, kind: d.kind, accountIds: d.accountIds, audienceId: d.audienceId ?? null });
    return isRefused(story) ? story : { story };
  } catch (err) {
    return actionError(err, "The counts could not be read. Try again.");
  }
}

export async function createAudienceAction(d: AudienceDraftInput): Promise<ActionState> {
  let id: string;
  try {
    const done = await createAudience(getDb(), await requireActionUser(), inputOf(d));
    if (isRefused(done)) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The audience could not be saved. Try again.");
  }
  revalidatePath("/ads");
  redirect(`/ads/${id}`);
}

export async function updateAudienceAction(id: string, d: AudienceDraftInput): Promise<ActionState> {
  try {
    const done = await updateAudience(getDb(), await requireActionUser(), id, inputOf(d));
    if (isRefused(done)) return done;
    revalidatePath("/ads");
    revalidatePath(`/ads/${id}`);
    return { ok: true, notice: !done.changed.length ? "Nothing changed." : done.sentBackToDraft ? "Saved. It is a draft again: the ask was for something else." : "Saved." };
  } catch (err) {
    return actionError(err, "The audience could not be saved. Try again.");
  }
}
