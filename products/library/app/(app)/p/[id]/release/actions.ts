"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { releaseFileVersion } from "@/lib/files/release";

/**
 * An admin releases one held version of a file, on its page, with a reason (§16.4, lib/files/release.ts,
 * which checks who is asking: an active admin, never an agent).
 */
export async function releaseFileAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const pageId = String(form.get("pageId") ?? "");
  const raw = String(form.get("version") ?? "");
  try {
    const user = await requireActionUser();
    const released = await releaseFileVersion(
      { actorId: user.id, organisationId: user.organisationId, pageId, version: /^\d+$/.test(raw) ? Number(raw) : NaN, reason: String(form.get("reason") ?? "") },
      getDb(),
    );
    if (!released.ok) return { error: released.message };
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: `Released version ${raw}: it may be shared, put in a room or exported, and agents may read it.` };
  } catch (err) {
    return actionError(err, "Could not release that version.");
  }
}
