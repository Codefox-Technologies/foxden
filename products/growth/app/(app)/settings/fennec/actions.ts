"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { readFennecAgain } from "@/lib/fennec/link";
import { readFennecDealsNow } from "@/lib/revenue/deals";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { startHandover } from "@/lib/outbound/handover";
import { HANDOVER_COPY } from "@/lib/outbound/words";

export async function handOverSequencesAction(_prev: ActionState): Promise<ActionState> {
  try {
    const done = await startHandover(getDb(), await requireActionUser(), "screen");
    if ("error" in done) return done;
    revalidatePath("/outreach");
    return { notice: HANDOVER_COPY.queued };
  } catch (err) {
    return actionError(err, "The hand-over could not start just now. Try again.");
  }
}

export async function readFennecAgainAction(_prev: ActionState): Promise<ActionState> {
  try {
    const by = await requireActionUser();
    const done = await readFennecAgain(getDb(), by);
    if ("error" in done) return done;
    const deals = await readFennecDealsNow(getDb(), by);
    if (isRefused(deals)) return deals;
    revalidatePath("/settings/connections");
    if (!done.queued) return { notice: "A Fennec read was already requested this minute." };
    return { notice: `${HEAD.name} reads Fennec again now. This page shows the result in a moment.` };
  } catch (err) {
    return actionError(err, `${HEAD.name} could not ask for a read just now. Try again.`);
  }
}
