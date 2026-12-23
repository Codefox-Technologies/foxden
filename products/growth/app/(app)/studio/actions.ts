"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { updateCampaign } from "@/lib/campaigns/campaigns";
import { setSubjectTest } from "@/lib/campaigns/subject-test";
import { createDraft, discardDraft, restoreDraft, useDraft } from "@/lib/studio/drafts";
import { createPostDraft } from "@/lib/studio/post-drafts";
import { createPageDraft } from "@/lib/studio/page-drafts";
import { createBlogPostDraft } from "@/lib/studio/blog-post-drafts";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { libraryImage } from "@/lib/design/images";
import { makeImage } from "@/lib/studio/images";
import { suggestSubjects } from "@/lib/studio/subjects";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import { MATERIAL_COPY, PICTURE_REFUSE, SOURCE_WORDS, SUBJECT_REFUSE, WORDS_REFUSE } from "@/lib/studio/words";
import { findMaterial } from "@/lib/studio/material/client";
import { growthSources } from "@/lib/studio/sources";
import { listTestimonials, testimonialUse } from "@/lib/feedback/testimonials";
import { materialOn } from "@/lib/studio/settings";

/**
 * `attempt`: the attempt id this answer is for, so the form renews it only on a definite verdict on that very id
 * (`lib/studio/attempt.ts`). `keepAttempt`: the outcome is not known (a timeout, a throw), so the form keeps its
 * id and a second press finds the first's draft instead of making a second.
 */
export type DraftActionState = ActionState & { href?: string; id?: string } & AttemptAnswer;

const startOf = (value: string) => {
  const [kind, id] = value.split(":");
  return kind === "campaign" && id ? { campaign_id: id } : kind === "template" && id ? { template_id: id } : undefined;
};

export async function createDraftAction(_prev: DraftActionState, form: FormData): Promise<DraftActionState> {
  const attempt = form.get("attempt") ? String(form.get("attempt")) : undefined;
  try {
    const done = await createDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: form.has("brief") ? String(form.get("brief")) : undefined,
        materialIds: form.getAll("material_id").map(String),
        testimonialIds: form.getAll("testimonial_id").map(String),
        startFrom: startOf(String(form.get("start") ?? "")),
        againOf: form.get("again_of") ? String(form.get("again_of")) : undefined,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    revalidatePath("/studio");
    return { ok: true, id: done.id, href: `/studio/drafts/${done.id}`, attempt };
  } catch (err) {
    // A step that threw may have saved the draft first: the outcome is unknown, so the same ask is sent again.
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

export async function createPostDraftAction(_prev: DraftActionState, form: FormData): Promise<DraftActionState> {
  const attempt = form.get("attempt") ? String(form.get("attempt")) : undefined;
  try {
    const done = await createPostDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: form.has("brief") ? String(form.get("brief")) : undefined,
        materialIds: form.getAll("material_id").map(String),
        testimonialId: form.getAll("testimonial_id").map(String)[0] || undefined,
        accountIds: form.getAll("account_id").map(String),
        againOf: form.get("again_of") ? String(form.get("again_of")) : undefined,
        timeZone: form.get("time_zone") ? String(form.get("time_zone")) : undefined,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    revalidatePath("/studio");
    return { ok: true, id: done.id, href: `/studio/drafts/${done.id}`, attempt };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

export async function createPageDraftAction(_prev: DraftActionState, form: FormData): Promise<DraftActionState> {
  const attempt = form.get("attempt") ? String(form.get("attempt")) : undefined;
  try {
    const done = await createPageDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: form.has("brief") ? String(form.get("brief")) : undefined,
        materialIds: form.getAll("material_id").map(String),
        testimonialIds: form.getAll("testimonial_id").map(String),
        formId: form.get("form_id") ? String(form.get("form_id")) : undefined,
        againOf: form.get("again_of") ? String(form.get("again_of")) : undefined,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    revalidatePath("/studio");
    return { ok: true, id: done.id, href: `/studio/drafts/${done.id}`, attempt };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

export async function createBlogPostDraftAction(_prev: DraftActionState, form: FormData): Promise<DraftActionState> {
  const attempt = form.get("attempt") ? String(form.get("attempt")) : undefined;
  try {
    const done = await createBlogPostDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: form.has("brief") ? String(form.get("brief")) : undefined,
        materialIds: form.getAll("material_id").map(String),
        sourceId: form.get("source_id") ? String(form.get("source_id")) : undefined,
        testimonialIds: form.getAll("testimonial_id").map(String),
        againOf: form.get("again_of") ? String(form.get("again_of")) : undefined,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    revalidatePath("/studio");
    return { ok: true, id: done.id, href: `/studio/drafts/${done.id}`, attempt };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

/**
 * A redirect, not an answer the form acts on: the draft's page redraws as used in the same response, and the
 * form that would have acted on it is gone by then.
 */
export async function useDraftAction(id: string, _prev: DraftActionState, form: FormData): Promise<DraftActionState> {
  let href: string;
  try {
    const done = await useDraft(getDb(), await requireActionUser(), id, { as: String(form.get("as") ?? ""), subjectIndex: form.get("subject") ? Number(form.get("subject")) : undefined, revision: form.get("revision") ? Number(form.get("revision")) : undefined });
    if (isRefused(done)) return done;
    const t = done.target;
    href = t.kind === "campaign" ? `/campaigns/${t.id}/write` : t.kind === "template" ? `/templates/${t.id}` : t.kind === "post" ? `/posts/${t.id}` : t.kind === "page" ? `/pages/${t.id}/edit` : t.kind === "blog_post" ? `/blog/${t.id}/edit` : `/journeys/${t.id}/emails/${t.stepId}`;
  } catch (err) {
    return actionError(err, "The draft could not be used just now. Try again.");
  }
  revalidatePath("/studio");
  redirect(href);
}

export async function discardDraftAction(id: string): Promise<DraftActionState> {
  try {
    const done = await discardDraft(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    revalidatePath(`/studio/drafts/${id}`);
    return { ok: true, notice: "Draft discarded." };
  } catch (err) {
    return actionError(err, "The draft could not be discarded. Try again.");
  }
}

export async function restoreDraftAction(id: string): Promise<DraftActionState> {
  try {
    const done = await restoreDraft(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/studio");
    revalidatePath(`/studio/drafts/${id}`);
    return { ok: true, notice: "Draft restored." };
  } catch (err) {
    return actionError(err, "The draft could not be restored. Try again.");
  }
}

/** Saves nothing. */
export async function suggestSubjectsAction(input: { document: unknown; subject: string; attempt?: string }): Promise<ActionState & { subjects?: Array<{ subject: string; preview: string }> } & AttemptAnswer> {
  const attempt = input.attempt;
  try {
    const done = await suggestSubjects(getDb(), await requireActionUser(), { document: input.document, subject: input.subject, requestId: attempt });
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    return { subjects: done.subjects, attempt };
  } catch (err) {
    return { ...actionError(err, SUBJECT_REFUSE.failed), attempt, keepAttempt: true };
  }
}

/** A campaign's draft only: both functions refuse otherwise. */
export async function testSubjectsAction(campaignId: string, first: string, second: string): Promise<ActionState> {
  try {
    const db = getDb();
    const by = await requireActionUser();
    const subject = await updateCampaign(db, by, campaignId, { subject: first });
    if (isRefused(subject)) return subject;
    const test = await setSubjectTest(db, by, campaignId, { subject: second });
    if (isRefused(test)) return test;
    revalidatePath(`/campaigns/${campaignId}/write`);
    return { ok: true, notice: `Two subjects will be tested: "${first}" against "${second}". Change how on the Send stage.` };
  } catch (err) {
    return actionError(err, "The test could not be set. Try again.");
  }
}

export async function makeImageAction(input: { description: string; shape: string; attempt?: string }): Promise<ActionState & { image?: ReturnType<typeof libraryImage> } & AttemptAnswer> {
  const attempt = input.attempt;
  try {
    const done = await makeImage(getDb(), await requireActionUser(), { description: input.description, shape: input.shape, requestId: attempt });
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { ...done, attempt };
    return { image: libraryImage(done), attempt };
  } catch (err) {
    // A step that threw may have kept the picture first: the outcome is unknown, so the same ask is sent again.
    return { ...actionError(err, PICTURE_REFUSE.failed), attempt, keepAttempt: true };
  }
}

export interface PickItem {
  id: string;
  kind: "call" | "meeting" | "page" | "campaign" | "post" | "testimonial";
  title: string;
  sub: string | null;
  at: string | null;
}

/** Only what the person may see now. Reads only. */
export async function pickAction(tab: "call" | "meeting" | "page" | "inside" | "quote", q: string): Promise<{ items: PickItem[]; unavailable: string[] }> {
  try {
    const db = getDb();
    const user = await requireActionUser();
    const query = q.slice(0, 200);
    if (tab === "inside") return { items: (await growthSources(db, user, { q: query })).map((s) => ({ id: s.id, kind: s.kind, title: s.title, sub: s.kind === "campaign" ? "A sent email" : s.kind === "page" ? "A live page" : "A post", at: s.at })), unavailable: [] };
    if (tab === "quote") {
      const rows = (await listTestimonials(db, { filter: "agreed", limit: 50 })).rows;
      return {
        items: rows.flatMap((t) => {
          const use = testimonialUse(t);
          if (!use.ok || (query && !`${use.words} ${use.attribution}`.toLowerCase().includes(query.toLowerCase()))) return [];
          return [{ id: t.id, kind: "testimonial" as const, title: use.words.length > 140 ? `${use.words.slice(0, 139)}…` : use.words, sub: use.attribution || WORDS_REFUSE.unnamed, at: null }];
        }),
        unavailable: [],
      };
    }
    if (!materialOn()) return { items: [], unavailable: [] };
    const found = await findMaterial(user, { kinds: [tab], q: query || undefined }, { presence: await screenPresence() });
    return { items: found.items.flatMap((m) => (m.kind === "mention" ? [] : [{ id: m.id, kind: m.kind, title: m.title, sub: m.detail, at: m.at }])), unavailable: found.unavailable.map((u) => `${SOURCE_WORDS[u.source].label} ${MATERIAL_COPY.unavailable[u.why]}`) };
  } catch {
    return { items: [], unavailable: ["It could not be read just now. Try again in a minute."] };
  }
}
