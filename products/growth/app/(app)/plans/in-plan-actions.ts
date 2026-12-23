"use server";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { createPostAction as createBlogPostAction } from "@/app/(app)/blog/actions";
import { createCampaignAction } from "@/app/(app)/campaigns/actions";
import { createFormAction } from "@/app/(app)/forms/actions";
import { createJourneyAction } from "@/app/(app)/journeys/actions";
import { createShortLinkAction } from "@/app/(app)/links/actions";
import { createSequenceAction } from "@/app/(app)/outreach/actions";
import { createPageAction } from "@/app/(app)/pages/actions";
import { savePostAction, type PostForm, type SaveAnswer } from "@/app/(app)/posts/actions";
import { addToPlan } from "@/lib/plans/in-plan";
import { planNoteWords } from "@/lib/plans/words";

/** The screen binds the plan; adding never sends, releases or holds anything. */
const withPlan = (planId: string, form: FormData): FormData => {
  form.set("plan", planId);
  return form;
};

export async function createCampaignInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createCampaignAction(prev, withPlan(planId, form));
}
export async function createPageInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createPageAction(prev, withPlan(planId, form));
}
export async function createFormInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createFormAction(prev, withPlan(planId, form));
}
export async function createBlogPostInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createBlogPostAction(prev, withPlan(planId, form));
}
export async function createShortLinkInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createShortLinkAction(prev, withPlan(planId, form));
}
export async function createJourneyInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createJourneyAction(prev, withPlan(planId, form));
}
export async function createSequenceInPlanAction(planId: string, prev: ActionState, form: FormData): Promise<ActionState> {
  return createSequenceAction(prev, withPlan(planId, form));
}

/** The post is made first, then added to the plan; its save says when it could not be. */
export async function savePostInPlanAction(planId: string, form: PostForm): Promise<SaveAnswer> {
  const done = await savePostAction(form);
  if (form.id || !done.id) return done;
  const missed = planNoteWords(await addToPlan(planId, "post", done.id));
  return missed ? { ...done, notice: `${missed.title}. ${missed.body}` } : done;
}
