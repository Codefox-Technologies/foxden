"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { DEMO_KEEPS_OFF, isDemoVisitor } from "@/modules/signin/demo-door";
import { CHANGED, release } from "@/modules/suite-waiting/release";
import { decide } from "@/modules/suite-waiting/service";
import { currentDecider } from "./decider";

const ENDED = "Your session has ended. Sign in again to decide.";
const NOTHING = "Nothing waits under that any more. It was decided already, or it lapsed.";

/**
 * The person's own click is the only way a kept call is made: no tool approves one, or an assistant would let
 * itself through.
 */
export async function approveWaitingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await currentDecider();
  if (!by) return { ok: false, error: ENDED };
  // The demo's shared person never sends anything out for the next visitor.
  if (isDemoVisitor(by)) return { ok: false, error: DEMO_KEEPS_OFF };
  const out = await release(db, String(form.get("id") ?? ""), by, String(form.get("seen") ?? ""));
  revalidatePath("/waiting");
  if (out === CHANGED) return { ok: false, error: "It changed since you opened this page, or its app did not answer. Nothing was sent. Read it again below." };
  if (!out) return { ok: false, error: NOTHING };
  return out.ok ? { ok: true, notice: "Done. It has gone out." } : { ok: false, error: `It did not go through. ${out.answer.slice(0, 400)}` };
}

export async function declineWaitingAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const by = await currentDecider();
  if (!by) return { ok: false, error: ENDED };
  const row = await decide(db, String(form.get("id") ?? ""), by, false);
  revalidatePath("/waiting");
  return row ? { ok: true, notice: "Declined. Nothing was sent." } : { ok: false, error: NOTHING };
}
