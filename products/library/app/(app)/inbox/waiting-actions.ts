"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { acceptWaiting, refsOf, rejectWaiting, type Decided, type Refused } from "@/lib/waiting/decide";

/**
 * Waiting for you's accept and turn down, one item or a chosen set (H10; lib/waiting/decide.ts). Each item goes through
 * the function its own screen calls, one after another, so each decides its own rights, lock and conflicts again; this
 * only carries what the list sent (each item's kind and id, and a suggestion's changes by the hashes it showed).
 */

export type DecideWaitingState = ActionState<{ results?: Array<Decided | Refused> }>;

export async function decideWaitingAction(decision: "accept" | "reject", raw: unknown): Promise<DecideWaitingState> {
  try {
    const user = await requireActionUser();
    if (decision !== "accept" && decision !== "reject") throw new Error("Choose to accept or turn down.");
    const refs = refsOf(raw);
    const viewer = viewerOf(user);
    const results: Array<Decided | Refused> = [];
    for (const ref of refs) results.push(decision === "accept" ? await acceptWaiting(viewer, ref, getDb()) : await rejectWaiting(viewer, ref, getDb()));
    revalidatePath("/inbox");
    revalidatePath("/p/[id]", "layout");
    revalidatePath("/s/[slug]", "layout");
    const done = results.filter((r) => r.ok).length;
    return { ok: done > 0, results, ...(done ? { notice: refs.length === 1 ? results[0]!.words : `${decision === "accept" ? "Accepted" : "Turned down"} ${done} of ${refs.length}.` } : { error: results[0]!.words }) };
  } catch (err) {
    return actionError(err, decision === "accept" ? "Could not accept that." : "Could not turn that down.");
  }
}
