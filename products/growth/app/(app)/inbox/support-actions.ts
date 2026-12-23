"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { handToSupport } from "@/lib/listening/support";
import { SUPPORT_COPY } from "@/lib/listening/support-words";

export async function handToSupportAction(id: string, input: { name: string; email: string; note: string }): Promise<ActionState<{ url?: string }>> {
  try {
    const done = await handToSupport(getDb(), await requireActionUser(), id, input);
    if (isRefused(done)) return done;
    revalidatePath("/inbox");
    return { ok: true, notice: done.created ? SUPPORT_COPY.handed(done.inbox) : SUPPORT_COPY.handedAgain, url: done.url };
  } catch (err) {
    return actionError(err, "It could not be handed to support. Try again.");
  }
}
