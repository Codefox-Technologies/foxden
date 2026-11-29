"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { revertSession } from "@/lib/ai-sessions/revert";
import { APPLIED, RETRYABLE } from "@/lib/ai-sessions/words";

/**
 * "Revert this session" (design §6.4), asking for its person itself: the revert runs
 * with their own rights, and a page they cannot edit is listed, never touched. One call works through
 * `LIBRARY_REVERT_PAGES_PER_CALL` pages; `carryOn` asks the screen to call again with the same key, which
 * resumes where this one stopped and applies nothing twice.
 */
export type RevertState = ActionState<{ carryOn?: boolean; applied?: number; left?: number; retry?: number }>;

export async function revertSessionAction(sessionId: string, idempotencyKey: string): Promise<RevertState> {
  try {
    const user = await requireActionUser();
    const answer = await revertSession({ ...viewerOf(user), kind: user.kind }, { sessionId, idempotencyKey });
    if (!answer.ok) return { error: answer.message };
    const applied = answer.pages.filter((p) => APPLIED.has(p.outcome)).length;
    const retry = answer.pages.filter((p) => RETRYABLE.has(p.outcome)).length;
    const left = answer.pages.filter((p) => !APPLIED.has(p.outcome) && !RETRYABLE.has(p.outcome) && p.outcome !== "unchanged").length;
    for (const p of answer.pages) revalidatePath(`/p/${p.pageId}`, "layout");
    revalidatePath(`/ai-sessions/${encodeURIComponent(sessionId)}`);
    if (answer.carryOn) return { ok: true, carryOn: true, applied, left, retry };
    const words = [
      applied ? `Reverted ${applied} page${applied === 1 ? "" : "s"}.` : "Nothing needed reverting.",
      left ? `${left} left as ${left === 1 ? "it is" : "they are"} for you to decide.` : null,
      retry ? `${retry} to try again once ${retry === 1 ? "its" : "their"} live edits are resolved.` : null,
    ].filter(Boolean);
    return { ok: true, carryOn: false, applied, left, retry, notice: words.join(" ") };
  } catch (err) {
    return actionError(err, "Could not revert that session.");
  }
}
