"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createReviewCampaign } from "@/lib/feedback/campaign";
import { turnOffSurveyLink } from "@/lib/feedback/link";
import { addReviewSite, removeReviewSite, updateReviewSite, type SiteInput } from "@/lib/feedback/reviews";
import { addTestimonial, markQuotable, updateTestimonial, withdrawTestimonial } from "@/lib/feedback/testimonials";
import { text } from "@/lib/feedback/form-text";

const inputOf = (form: FormData): SiteInput => ({ kind: text(form, "kind"), name: text(form, "name"), url: text(form, "url"), buttonLabel: text(form, "buttonLabel"), prompt: text(form, "prompt"), agreement: text(form, "agreement") });

export async function addSiteAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addReviewSite(getDb(), await requireActionUser(), inputOf(form));
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The site could not be added. Try again.");
  }
  revalidatePath("/reviews");
  return { notice: "Added. A review request can ask there now." };
}

export async function saveSiteAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateReviewSite(getDb(), await requireActionUser(), id, { ...inputOf(form), kind: undefined });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The site could not be saved. Try again.");
  }
  revalidatePath("/reviews");
  return { notice: "Saved." };
}

export async function removeSiteAction(id: string): Promise<ActionState> {
  try {
    const done = await removeReviewSite(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The site could not be removed. Try again.");
  }
  revalidatePath("/reviews");
  return { notice: "Removed." };
}

/** Nothing is sent. */
export async function askForReviewsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const made = await createReviewCampaign(getDb(), await requireActionUser(), form.getAll("site").map(String));
    if ("error" in made) return made;
    id = made.id;
  } catch (err) {
    return actionError(err, "The email could not be made. Try again.");
  }
  revalidatePath("/campaigns");
  redirect(`/campaigns/${id}/write`);
}

/** The words wait for the customer's agreement. */
export async function addTestimonialAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const made = await addTestimonial(getDb(), await requireActionUser(), { text: text(form, "text"), authorName: text(form, "authorName"), detail: text(form, "detail"), contactId: text(form, "contactId"), nameAs: text(form, "nameAs") });
    if ("error" in made) return made;
    id = made.id;
  } catch (err) {
    return actionError(err, "The testimonial could not be added. Try again.");
  }
  revalidatePath("/reviews");
  redirect(`/reviews/testimonials/${id}`);
}

export async function featureTestimonialAction(id: string, featured: boolean): Promise<ActionState> {
  try {
    const done = await updateTestimonial(getDb(), await requireActionUser(), id, { featured });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
  revalidatePath(`/reviews/testimonials/${id}`);
  revalidatePath("/reviews");
  return { notice: featured ? "Featured." : "No longer featured." };
}

export async function saveTestimonialWordsAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateTestimonial(getDb(), await requireActionUser(), id, { text: text(form, "text"), authorName: text(form, "authorName"), detail: text(form, "detail") });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
  revalidatePath(`/reviews/testimonials/${id}`);
  return { notice: "Saved. The agreement link shows the new words." };
}

export async function withdrawTestimonialAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await withdrawTestimonial(getDb(), await requireActionUser(), id, { note: form.get("note") });
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be withdrawn. Try again.");
  }
  revalidatePath(`/reviews/testimonials/${id}`);
  revalidatePath("/reviews");
  return { notice: "Withdrawn. Take it down wherever you used it." };
}

/** A person's only (no tool). */
export async function markQuotableAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await markQuotable(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be recorded. Try again.");
  }
  revalidatePath(`/reviews/testimonials/${id}`);
  revalidatePath("/reviews");
  return { notice: "Recorded: their words may be quoted." };
}

/** Never held. Its page then says it takes no more answers. */
export async function turnOffSurveyLinkAction(id: string): Promise<ActionState> {
  try {
    const done = await turnOffSurveyLink(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "It could not be turned off. Try again.");
  }
  revalidatePath("/reviews");
  return { notice: "Turned off. The link takes no more answers." };
}
