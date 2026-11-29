"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { acceptPageProposal, declinePageProposal } from "@/lib/proposals/new-page";

/**
 * A proposed page's review (0060; lib/proposals/new-page.ts): accept it into the space, or decline it. lib/proposals
 * decides the right again under the proposal's lock: these only carry what the screen sent.
 */

export type AcceptState = ActionState<{ pageId?: string }>;

export async function acceptPageProposalAction(slug: string, proposalId: string): Promise<AcceptState> {
  try {
    const user = await requireActionUser();
    const r = await acceptPageProposal({ viewer: viewerOf(user), proposalId: String(proposalId) }, getDb());
    revalidatePath(`/s/${slug}`, "layout");
    if (!r.ok) return { ok: false, error: r.message };
    const also = [r.keyLeftOff ? `Another page has the key "${r.keyLeftOff}" now, so this one has none.` : null, r.parentGone ? "The page it was to go under is gone, so it is at the top of the space." : null].filter(Boolean);
    return { ok: true, pageId: r.pageId ?? undefined, notice: ["Accepted: the page is in the space.", ...also].join(" ") };
  } catch (err) {
    return actionError(err, "Could not accept the page.");
  }
}

export async function declinePageProposalAction(slug: string, proposalId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const r = await declinePageProposal({ viewer: viewerOf(user), proposalId: String(proposalId) }, getDb());
    revalidatePath(`/s/${slug}`, "layout");
    return r.ok ? { ok: true, notice: "Declined: nothing was added to the space." } : { ok: false, error: r.message };
  } catch (err) {
    return actionError(err, "Could not decline the page.");
  }
}
