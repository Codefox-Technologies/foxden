"use server";

import { revalidatePath } from "next/cache";
import { actionError } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { createPost, deletePost, duplicatePost, updatePost } from "@/lib/social/posts";
import { findHandles } from "@/lib/social/handles";
import { cropImage, imagePath } from "@/lib/design/images";
import { updateVideo, videoChangeRefusal } from "@/lib/social/videos";
import type { NetworkOptions } from "@/lib/db/schema/social";
import type { AttemptAnswer } from "@/lib/studio/attempt";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { markUsedFromEditor } from "@/lib/studio/place";
import { createPostDraft } from "@/lib/studio/post-drafts";
import { fitPost } from "@/lib/studio/helpers";
import { HELPER_REFUSE } from "@/lib/studio/words";
import { costWords, readWords } from "@/lib/studio/words";

export interface PostForm {
  id?: string;
  version?: number;
  whose?: "company" | "me";
  name: string;
  text: string;
  versions: Record<string, string>;
  link: string;
  card?: { title?: string; description?: string; image?: null } | null;
  media: Array<{ image_id: string; alt: string }>;
  /** The parts after the first, in order; empty: one post. */
  thread?: Array<{ text: string; media: Array<{ image_id: string; alt: string }> }>;
  accountIds: string[];
  /** An instant, or "" for not planned yet. */
  publishAt: string;
  /** By name, or "" for none. */
  series?: string;
  /** The series' day of the week (monday to sunday), or "none". */
  seriesDay?: string;
  /** The accounts this post leaves the signature off. */
  signatureOff?: string[];
  firstComment?: string;
  firstCommentVersions?: Record<string, string>;
  /** For the networks that take one. */
  title?: string;
  /** The accounts it goes to by hand. */
  byHand?: string[];
  /** A studio draft the person used in the composer: marked used only once this save succeeds. */
  studioDraftId?: string;
  /** The video's library id, or null for none. */
  video?: string | null;
  /** Kept on the library's video when the post is saved. */
  videoAlt?: string;
  /** A frame or a picture from the image library (null: none), kept on the video when the post is saved. */
  videoCover?: { imageId: string; atMs: number | null } | null;
  /** The PDF's document id, or null for none. */
  document?: string | null;
  networkOptions?: NetworkOptions;
}

export interface SaveAnswer {
  error?: string;
  id?: string;
  version?: number;
  notice?: string;
}

export async function savePostAction(form: PostForm): Promise<SaveAnswer> {
  try {
    const by = await requireActionUser();
    const input = {
      name: form.name,
      text: form.text,
      versions: Object.fromEntries(Object.entries(form.versions).map(([k, text]) => [k, { text }])),
      link: form.link.trim() || null,
      ...(form.card ? { card: form.card } : {}),
      media: form.media,
      ...(form.thread !== undefined ? { thread: form.thread } : {}),
      accountIds: form.accountIds,
      publishAt: form.publishAt || null,
      ...(form.series !== undefined ? { series: form.series } : {}),
      ...(form.seriesDay !== undefined ? { seriesDay: form.seriesDay } : {}),
      ...(form.signatureOff !== undefined ? { signatureOff: form.signatureOff } : {}),
      ...(form.firstComment !== undefined ? { firstComment: form.firstComment, firstCommentVersions: form.firstCommentVersions ?? {} } : {}),
      ...(form.title !== undefined ? { title: form.title } : {}),
      ...(form.byHand !== undefined ? { byHand: form.byHand } : {}),
      ...(form.video !== undefined ? { video: form.video } : {}),
      ...(form.document !== undefined ? { document: form.document } : {}),
      ...(form.networkOptions !== undefined ? { networkOptions: form.networkOptions } : {}),
    };
    // The alt text and cover are the library video's own: checked before anything is written, then kept once the
    // post is. They change every post that carries the video, this one too, so the version answered is the one after
    // both.
    const change = form.video && (form.videoAlt !== undefined || form.videoCover !== undefined) ? { alt: form.videoAlt, ...(form.videoCover !== undefined ? { cover: form.videoCover } : {}) } : null;
    if (form.video && change) {
      const refused = await videoChangeRefusal(getDb(), form.video, change);
      if (refused) return { error: refused };
    }
    const keepVideo = async (post: { id: string; version: number }) => {
      if (!form.video || !change) return { version: post.version, said: null };
      const kept = await updateVideo(getDb(), by, form.video, change, new Date(), { post });
      return isRefused(kept) ? kept : { version: kept.postVersion ?? post.version, said: kept.said };
    };
    if (!form.id) {
      const made = await createPost(getDb(), by, { ...input, whose: form.whose });
      if (isRefused(made)) return made;
      const kept = await keepVideo(made);
      if (isRefused(kept)) return kept;
      if (form.studioDraftId) await markUsedFromEditor(getDb(), by, form.studioDraftId, { kind: "post", id: made.id }, "post");
      revalidatePath("/posts");
      return { id: made.id, version: kept.version, notice: kept.said ? `Saved as a draft. ${kept.said}` : "Saved as a draft." };
    }
    const done = await updatePost(getDb(), by, form.id, input, { version: form.version });
    if (isRefused(done)) return done;
    const kept = await keepVideo(done.post);
    if (isRefused(kept)) return kept;
    if (form.studioDraftId) await markUsedFromEditor(getDb(), by, form.studioDraftId, { kind: "post", id: done.post.id }, "post");
    revalidatePath(`/posts/${form.id}`);
    revalidatePath("/posts");
    return { id: done.post.id, version: kept.version, notice: [done.said, kept.said].filter(Boolean).join(" ") || "Saved." };
  } catch (err) {
    return actionError(err, "The post could not be saved. Try again.");
  }
}

export async function deletePostAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await deletePost(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/posts");
    return {};
  } catch (err) {
    return actionError(err, "The post could not be deleted. Try again.");
  }
}

export async function duplicatePostAction(id: string, whose?: "company" | "me"): Promise<{ error?: string; id?: string }> {
  try {
    const done = await duplicatePost(getDb(), await requireActionUser(), id, { whose });
    if (isRefused(done)) return done;
    revalidatePath("/posts");
    return { id: done.id };
  } catch (err) {
    return actionError(err, "The post could not be duplicated. Try again.");
  }
}

/** Never anything it did not keep. */
export interface ProposedPost {
  id: string;
  name: string;
  text: string;
  versions: Record<string, string>;
  link: string | null;
  notes: string[];
  read: string | null;
  sources: string[];
  pictureIdea: { description: string; shape: string } | null;
  cost: string | null;
}

export type DraftPostState = { error?: string; draft?: ProposedPost } & AttemptAnswer;

/** Kept at once for the asker alone. */
export async function draftPostAction(input: {
  brief: string;
  materialIds: string[];
  sourceId?: string | null;
  testimonialId?: string | null;
  accountIds: string[];
  postId?: string | null;
  currentWords?: string;
  againOf?: string | null;
  timeZone?: string;
  attempt?: string;
}): Promise<DraftPostState> {
  const attempt = input.attempt;
  try {
    const done = await createPostDraft(
      getDb(),
      await requireActionUser(),
      {
        brief: input.brief,
        materialIds: input.materialIds,
        sourceId: input.sourceId || undefined,
        testimonialId: input.testimonialId || undefined,
        accountIds: input.accountIds,
        postId: input.postId || undefined,
        currentWords: input.currentWords,
        againOf: input.againOf || undefined,
        timeZone: input.timeZone,
        requestId: attempt,
      },
      { via: "screen", presence: await screenPresence() },
    );
    if ("unknown" in done) return { error: done.error, attempt, keepAttempt: true };
    if (isRefused(done)) return { error: done.error, attempt };
    revalidatePath("/studio");
    const p = done.post!;
    return {
      attempt,
      draft: {
        id: done.id,
        name: done.name,
        text: p.text,
        versions: Object.fromEntries(Object.entries(p.versions).map(([k, v]) => [k, v ?? ""])),
        link: p.link,
        notes: done.notes,
        read: readWords(done.read),
        sources: done.sources.map((s) => s.title),
        pictureIdea: p.picture_idea,
        cost: costWords(done.usage),
      },
    };
  } catch (err) {
    return { ...actionError(err, "The draft could not be made just now. Try again in a minute."), attempt, keepAttempt: true };
  }
}

export type FitState = { error?: string; text?: string; count?: number; limit?: number };

/** It keeps nothing, so it carries no request id: each press is a new ask. */
export async function fitPostAction(input: { text: string; link: string; network: string; goal: "fit" | "version"; limits?: Record<string, unknown> }): Promise<FitState> {
  try {
    const done = await fitPost(getDb(), await requireActionUser(), { text: input.text, link: input.link, network: input.network, goal: input.goal, limits: input.limits });
    if (isRefused(done)) return { error: done.error };
    return { text: done.text, count: done.count, limit: done.limit };
  } catch (err) {
    return actionError(err, HELPER_REFUSE.failed);
  }
}

export async function findHandlesAction(accountId: string, typed: string): Promise<{ error: string } | { handles: Array<{ handle: string; name: string }> }> {
  try {
    const by = await requireActionUser();
    return await findHandles(getDb(), by, accountId, typed);
  } catch (err) {
    return actionError(err, "Handles could not be looked up. Type the full handle instead.");
  }
}

/** The new picture is kept beside the original. */
export async function cropPictureAction(input: { imageId: string; area: unknown; shape?: string }): Promise<{ error: string } | { image: { id: string; src: string; name: string; width: number; height: number; mime: string } }> {
  try {
    const by = await requireActionUser();
    const kept = await cropImage(getDb(), by, input);
    if ("error" in kept) return kept;
    return { image: { id: kept.id, src: imagePath(kept.name), name: kept.originalName, width: kept.width, height: kept.height, mime: kept.mime } };
  } catch (err) {
    return actionError(err, "The picture could not be cropped. Try again.");
  }
}
