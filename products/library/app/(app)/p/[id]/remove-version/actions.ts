"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { removeOldVersion } from "@/lib/files/purge";

export type VersionRemovedState = ActionState & { also?: string };

/**
 * lib/files/purge.ts checks who is asking: an active manager, never an agent. The answer names the other
 * pages that hold the same file.
 */
export async function removeVersionAction(_prev: VersionRemovedState, form: FormData): Promise<VersionRemovedState> {
  const pageId = String(form.get("pageId") ?? "");
  const raw = String(form.get("version") ?? "");
  try {
    const removed = await removeOldVersion(getDb(), viewerOf(await requireActionUser()), { pageId, version: /^\d+$/.test(raw) ? Number(raw) : NaN, reason: String(form.get("reason") ?? "") });
    if (!removed.ok) return { error: removed.message };
    revalidatePath(`/p/${pageId}`, "layout");
    const others = removed.elsewhere.map((p) => `${p.pageId === pageId ? "this page" : `${p.title} in ${p.spaceName}`}${p.versions.length ? ` (version ${p.versions.join(", ")})` : ""}`);
    return { ok: true, notice: `Removed version ${raw}.`, ...(others.length ? { also: `The same file is still in ${others.join("; ")}.` } : {}) };
  } catch (err) {
    return actionError(err, "Could not remove that version.");
  }
}
