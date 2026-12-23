"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { releaseBlogChange, sendBackBlogChange, updateBlog, type BlogInput } from "@/lib/blog/blog";
import { archiveCategory, createCategory, moveCategories, restoreCategory, updateCategory } from "@/lib/blog/categories";
import { postFingerprint } from "@/lib/blog/fingerprint";
import { archivePost, createBlogPost, restorePost, updateBlogPost } from "@/lib/blog/posts";
import { moveScheduledPost, publishAskedPost, publishBlogPost, restorePostVersion, sendBackPost, unpublishPost, unschedulePost, type PublishOutcome } from "@/lib/blog/publish";
import { shareBlogPost } from "@/lib/blog/share";
import { PUBLISH_REFUSE } from "@/lib/blog/words";
import { onDayAt } from "@/lib/social/calendar-days";
import { isZone, wallTimeToUtc, zoneDate } from "@/lib/time/zones";
import type { BlogCategoryView } from "@/lib/blog/render";
import { getDb } from "@/lib/db/client";
import { createForm } from "@/lib/forms/forms";
import type { FormFacts } from "@/lib/pages/document";
import { formFacts, formViews } from "@/lib/pages/findings";
import type { FormView } from "@/lib/pages/render";
import type { PostSave } from "@/components/post-editor/PostEditor";
import { useDraft } from "@/lib/studio/use";
import { addToPlan, withPlanNote } from "@/lib/plans/in-plan";

/**
 * Each is one call to the function a tool calls (lib/blog/), so the refusals and activity entries are the same.
 * Releasing, publishing or sending back a tool's ask is a person's, with no tool.
 */

const refresh = () => {
  revalidatePath("/blog");
  revalidatePath("/blog/settings");
};

export async function createPostAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  let planNote: Awaited<ReturnType<typeof addToPlan>> = null;
  try {
    const done = await createBlogPost(getDb(), await requireActionUser(), { headline: String(form.get("headline") ?? "") });
    if ("error" in done) return done;
    id = done.id;
    planNote = await addToPlan(form.get("plan"), "blog_post", id);
  } catch (err) {
    return actionError(err, "The post could not be made. Try again.");
  }
  refresh();
  redirect(withPlanNote(`/blog/${id}/edit`, planNote));
}

export async function startFromStudioDraftAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const done = await useDraft(getDb(), await requireActionUser(), String(form.get("draft_id") ?? ""), { as: "blog_post" });
    if ("error" in done) return done;
    id = done.target.id;
  } catch (err) {
    return actionError(err, "The post could not be made from the draft. Try again.");
  }
  revalidatePath("/blog");
  revalidatePath("/studio");
  redirect(`/blog/${id}/edit`);
}

/** Refused when the draft changed under it. The live post never changes. */
export async function savePostAction(id: string, input: PostSave): Promise<ActionState & { base?: string }> {
  try {
    const done = await updateBlogPost(getDb(), await requireActionUser(), id, { document: input.document, slug: input.slug, base: input.base });
    if ("error" in done) return done;
    revalidatePath("/blog");
    revalidatePath(`/blog/${id}/edit`);
    return { notice: "Saved.", base: done.draftUpdatedAt.toISOString() };
  } catch (err) {
    return actionError(err, "The post could not be saved. Try again.");
  }
}

export async function makeCategoryForPostAction(name: string): Promise<{ category?: BlogCategoryView; error?: string }> {
  try {
    const done = await createCategory(getDb(), await requireActionUser(), { name });
    if ("error" in done) return { error: done.error };
    refresh();
    return { category: { id: done.id, name: done.name, slug: done.slug, inMenu: done.inMenu, onLivePost: false } };
  } catch (err) {
    return { error: actionError(err, "The category could not be made. Try again.").error };
  }
}

export async function makeFormForPostAction(): Promise<{ form?: FormView; facts?: FormFacts; error?: string }> {
  try {
    const db = getDb();
    const done = await createForm(db, await requireActionUser(), {}, { via: "screen" });
    if ("error" in done) return { error: done.error };
    revalidatePath("/forms");
    const [[form], [facts]] = await Promise.all([formViews(db, [done.id]), formFacts(db, [done.id])]);
    return { form, facts };
  } catch (err) {
    return { error: actionError(err, "The form could not be made. Try again.").error };
  }
}

export async function duplicatePostAction(id: string): Promise<ActionState> {
  let copy: string;
  try {
    const done = await createBlogPost(getDb(), await requireActionUser(), { fromPostId: id });
    if ("error" in done) return done;
    copy = done.id;
  } catch (err) {
    return actionError(err, "The post could not be copied. Try again.");
  }
  refresh();
  redirect(`/blog/${copy}/edit`);
}

export async function archivePostAction(id: string): Promise<ActionState> {
  try {
    const done = await archivePost(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh();
    return { notice: `${done.headline || "The post"} is archived.` };
  } catch (err) {
    return actionError(err, "The post could not be archived. Try again.");
  }
}

export async function restorePostAction(id: string): Promise<ActionState> {
  try {
    const done = await restorePost(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    refresh();
    return { notice: `${done.headline || "The post"} is back, as a draft.` };
  } catch (err) {
    return actionError(err, "The post could not be brought back. Try again.");
  }
}

const text = (form: FormData, key: string) => (form.has(key) ? String(form.get(key) ?? "") : undefined);

export async function createCategoryAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await createCategory(getDb(), await requireActionUser(), { name: text(form, "name"), description: text(form, "description"), inMenu: form.get("inMenu") === "on" });
    if ("error" in done) return done;
    refresh();
    return { notice: `${done.name} is made.` };
  } catch (err) {
    return actionError(err, "The category could not be made. Try again.");
  }
}

/** The address changes only while no live post is listed under the category. */
export async function updateCategoryAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateCategory(getDb(), await requireActionUser(), id, { name: text(form, "name"), slug: text(form, "slug"), description: text(form, "description") }, { via: "screen" });
    if ("error" in done) return done;
    refresh();
    return { notice: done.changed.length ? `${done.category.name} is saved.` : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The category could not be saved. Try again.");
  }
}

export async function setCategoryMenuAction(id: string, inMenu: boolean): Promise<ActionState> {
  try {
    const done = await updateCategory(getDb(), await requireActionUser(), id, { inMenu }, { via: "screen" });
    if ("error" in done) return done;
    refresh();
    return { notice: inMenu ? `${done.category.name} shows in the menu.` : `${done.category.name} is out of the menu.` };
  } catch (err) {
    return actionError(err, "The menu could not be changed. Try again.");
  }
}

export async function moveCategoriesAction(ids: string[]): Promise<ActionState> {
  try {
    const done = await moveCategories(getDb(), await requireActionUser(), ids);
    if ("error" in done) return done;
    refresh();
    return { notice: "The order is saved." };
  } catch (err) {
    return actionError(err, "The order could not be saved. Try again.");
  }
}

export async function archiveCategoryAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveCategory(getDb(), await requireActionUser(), id, { via: "screen" });
    if ("error" in done) return done;
    refresh();
    return { notice: `${done.category.name} is archived.` };
  } catch (err) {
    return actionError(err, "The category could not be archived. Try again.");
  }
}

export async function restoreCategoryAction(id: string): Promise<ActionState> {
  try {
    const done = await restoreCategory(getDb(), await requireActionUser(), id, { via: "screen" });
    if ("error" in done) return done;
    refresh();
    return { notice: `${done.category.name} is back.` };
  } catch (err) {
    return actionError(err, "The category could not be brought back. Try again.");
  }
}

function blogInput(section: string, form: FormData): BlogInput | null {
  const on = (key: string) => form.get(key) === "on";
  switch (section) {
    case "name":
      return { name: text(form, "name"), description: text(form, "description") };
    case "address":
      return { domainId: String(form.get("domainId") ?? "") };
    case "look":
      return { look: { background: text(form, "background"), accent: text(form, "accent"), type: text(form, "type"), header: { show: on("header") } } };
    case "footer":
      return { look: { footer: { words: text(form, "footerWords") ?? "", privacyUrl: text(form, "privacyUrl") ?? "", address: on("footerAddress") } } };
    case "end": {
      const end = String(form.get("end") ?? "none");
      return end === "form" ? { endFormId: String(form.get("endFormId") ?? "") || null } : end === "guide" ? { endGuideId: String(form.get("endGuideId") ?? "") || null } : { endFormId: null, endGuideId: null };
    }
    case "feed":
      return { look: { feed: text(form, "feed") } };
    case "search":
      return { look: { index: on("index") } };
    default:
      return null;
  }
}

export async function saveBlogAction(section: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const input = blogInput(section, form);
    if (!input) return { error: "There is no such part of the blog's settings." };
    const done = await updateBlog(getDb(), await requireActionUser(), input, { via: "screen" });
    if ("error" in done) return done;
    refresh();
    return { notice: done.changed.length ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The blog's settings could not be saved. Try again.");
  }
}

/** Exactly as the card drew it (its fingerprint, bound when the card was drawn). A person's act; no tool. */
export async function releaseBlogChangeAction(changeId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseBlogChange(getDb(), await requireActionUser(), changeId, { fingerprint });
    if ("error" in done) return done;
    refresh();
    return { notice: "Released. Readers see it now." };
  } catch (err) {
    return actionError(err, "The change could not be released. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackBlogChangeAction(changeId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackBlogChange(getDb(), await requireActionUser(), changeId, form.get("reason"));
    if ("error" in done) return done;
    refresh();
    return { notice: "Sent back." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

const postRefresh = (id: string) => {
  refresh();
  revalidatePath(`/blog/${id}`);
  revalidatePath("/calendar");
  revalidatePath("/");
};

/**
 * A wall time a person chose ("2027-03-11T09:00") on their own clock, as the instant it is; empty for "now". The
 * clocks skip some times: those answer an error.
 */
function chosenTime(wall: unknown, zone: unknown): { error: string } | { at: Date | null; said: string | null } {
  const raw = typeof wall === "string" ? wall.trim() : "";
  if (!raw) return { at: null, said: null };
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(raw);
  if (!m) return { error: "Choose a day and a time." };
  if (typeof zone !== "string" || !isZone(zone)) return { error: "Your device did not say its time zone. Reload the page and try again." };
  try {
    return wallTimeToUtc(m[1]!, m[2]!, zone);
  } catch {
    return { error: "Choose a day and a time." };
  }
}

function outcomeWords(done: PublishOutcome, zone: string | null, said: string | null): string {
  const when = done.at ? onDayAt(zoneDate(done.at, zone && isZone(zone) ? zone : "UTC")) : "";
  const base = done.outcome === "scheduled" ? `Scheduled for ${when}. Version ${done.version.number} goes live then, after its checks pass again.` : done.outcome === "asked" ? `Version ${done.version.number} waits for a person.` : `Version ${done.version.number} is live.`;
  return said ? `${base} ${said}` : base;
}

/** Carries the fingerprint the record was drawn with: refused when the post changed since. */
export async function publishPostAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState<{ outcome?: PublishOutcome["outcome"] }>> {
  try {
    const zone = String(form.get("zone") ?? "");
    const when = chosenTime(form.get("at"), zone);
    if ("error" in when) return when;
    const done = await publishBlogPost(getDb(), await requireActionUser(), id, { via: "screen", fingerprint: String(form.get("fingerprint") ?? ""), at: when.at, zone: zone || undefined });
    if ("error" in done) return done;
    postRefresh(id);
    return { notice: outcomeWords(done, zone, when.said), outcome: done.outcome };
  } catch (err) {
    return actionError(err, "The post could not be published. Try again.");
  }
}

/**
 * Saved (refused when it changed underneath), then published exactly as saved: the fingerprint of what was saved
 * is taken again under the post's lock.
 */
export async function publishFromEditorAction(id: string, input: PostSave & { publishAt: string; zone?: string }): Promise<ActionState & { href?: string; base?: string }> {
  try {
    const db = getDb();
    const by = await requireActionUser();
    const when = chosenTime(input.publishAt, input.zone);
    if ("error" in when) return when;
    const saved = await updateBlogPost(db, by, id, { document: input.document, slug: input.slug, base: input.base });
    if ("error" in saved) return saved;
    const done = await publishBlogPost(db, by, id, { via: "screen", fingerprint: postFingerprint(saved), at: when.at, zone: input.zone });
    if ("error" in done) return { ...done, base: saved.draftUpdatedAt.toISOString() };
    postRefresh(id);
    return { notice: outcomeWords(done, input.zone ?? null, when.said), href: `/blog/${id}` };
  } catch (err) {
    return actionError(err, "The post could not be published. Try again.");
  }
}

/** Bound to the draft as the record drew it (its fingerprint). */
export async function scheduleDraftAction(id: string, fingerprint: string, at: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await publishBlogPost(getDb(), await requireActionUser(), id, { via: "screen", fingerprint, at: new Date(at) });
    if ("error" in done) return done;
    postRefresh(id);
    return { notice: `Version ${done.version.number} is scheduled in its place, at the same time.` };
  } catch (err) {
    return actionError(err, "The draft could not be scheduled. Try again.");
  }
}

/** The same version, bound to the schedule the card drew. */
export async function movePostAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const zone = String(form.get("zone") ?? "");
    const when = chosenTime(form.get("at"), zone);
    if ("error" in when) return when;
    if (!when.at) return { error: PUBLISH_REFUSE.noTime };
    const done = await moveScheduledPost(getDb(), await requireActionUser(), id, { at: when.at, fingerprint, zone }, "screen");
    if ("error" in done) return done;
    postRefresh(id);
    const words = `Moved to ${onDayAt(zoneDate(done.at, isZone(zone) ? zone : "UTC"))}.`;
    return { notice: when.said ? `${words} ${when.said}` : words };
  } catch (err) {
    return actionError(err, "The post could not be moved. Try again.");
  }
}

/** Never held. */
export async function unschedulePostAction(id: string): Promise<ActionState> {
  try {
    const done = await unschedulePost(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    postRefresh(id);
    return { notice: done.changed ? "It is off the schedule. Its version is kept." : "It was not scheduled." };
  } catch (err) {
    return actionError(err, "The post could not be taken off the schedule. Try again.");
  }
}

/** Never held. */
export async function unpublishPostAction(id: string): Promise<ActionState> {
  try {
    const done = await unpublishPost(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    postRefresh(id);
    return { notice: done.changed ? `${done.post.headline || "The post"} is off the blog.` : "It was not live." };
  } catch (err) {
    return actionError(err, "The post could not be taken off the blog. Try again.");
  }
}

/** Exactly the version asked for. A person's act; no tool. */
export async function publishAskedPostAction(versionId: string): Promise<ActionState> {
  try {
    const done = await publishAskedPost(getDb(), await requireActionUser(), versionId);
    if ("error" in done) return done;
    postRefresh(done.post.id);
    return { notice: done.outcome === "scheduled" ? `Version ${done.version.number} is scheduled, as asked.` : `Version ${done.version.number} is live, as asked.` };
  } catch (err) {
    return actionError(err, "The post could not be published. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackPostAction(versionId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackPost(getDb(), await requireActionUser(), versionId, form.get("reason"));
    if ("error" in done) return done;
    postRefresh(done.post.id);
    return { notice: "Sent back, with your reason." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

/** Nothing goes live. */
export async function restorePostVersionAction(id: string, number: number): Promise<ActionState> {
  try {
    const done = await restorePostVersion(getDb(), await requireActionUser(), id, number);
    if ("error" in done) return done;
    postRefresh(id);
    return { notice: `Version ${number} is the draft now. Publish it when it is ready.` };
  } catch (err) {
    return actionError(err, "The version could not be brought back. Try again.");
  }
}

export async function sharePostAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  let made: string;
  try {
    const done = await shareBlogPost(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
    made = done.id;
  } catch (err) {
    return actionError(err, "The social post could not be made. Try again.");
  }
  revalidatePath("/posts");
  revalidatePath("/calendar");
  redirect(`/posts/${made}`);
}
