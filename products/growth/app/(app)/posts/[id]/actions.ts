"use server";

import { revalidatePath } from "next/cache";
import { actionError } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { moveCalendarItem } from "@/lib/social/calendar";
import { releasePost, releaseWaitingPost, resolveTarget, sendBackPost, unschedulePost } from "@/lib/social/release";

type Answer = { error?: string; notice?: string };

export async function markPostedByHandAction(_prev: Answer, form: FormData): Promise<Answer> {
  try {
    const { markPostedByHand } = await import("@/lib/social/by-hand");
    const { BY_HAND } = await import("@/lib/social/words");
    const id = String(form.get("post") ?? "");
    const marked = await markPostedByHand(getDb(), await requireActionUser(), id, String(form.get("account") ?? ""), { url: form.get("link") ?? "", via: "screen" });
    if (isRefused(marked)) return marked;
    return done(id, marked.figures ? `${BY_HAND.marked} Its figures are read from the link.` : BY_HAND.marked);
  } catch (err) {
    return actionError(err, "It could not be marked. Try again.");
  }
}

const doneOf = (id: string): Answer => done(id, "");
const done = (id: string, notice: string): Answer => {
  revalidatePath(`/posts/${id}`);
  revalidatePath("/posts");
  revalidatePath("/calendar");
  return { notice };
};

/** The rule decides whether it goes or asks for this person; the form carries the version the page drew. */
export async function releasePostAction(id: string, input: { at?: string; version: number; note?: string }): Promise<Answer> {
  try {
    const row = await releasePost(getDb(), await requireActionUser(), id, { at: input.at || undefined, version: input.version, note: input.note, via: "screen" });
    if (isRefused(row)) return row;
    return done(id, row.state === "waiting" ? "Asked: it waits for a person who can release it." : row.state === "scheduled" ? "Scheduled." : "Publishing now.");
  } catch (err) {
    return actionError(err, "The post could not be released. Try again.");
  }
}

/**
 * Carries the version the page drew and the time its dialog named; either moved, it is refused and the page says
 * the new time.
 */
export async function queuePostAction(id: string, input: { version: number; note?: string; atShown: string }): Promise<Answer> {
  try {
    const { queuePost, queueTimeWords } = await import("@/lib/social/queue");
    const done = await queuePost(getDb(), await requireActionUser(), id, { via: "screen", version: input.version, note: input.note, atShown: input.atShown });
    if (isRefused(done)) return done;
    const when = queueTimeWords(done.at, done.zone);
    return done.waits ? { ...doneOf(id), notice: `Asked: it waits for a person, asking for ${when}.` } : { ...doneOf(id), notice: `In the queue: it goes ${when} (${done.zone}).` };
  } catch (err) {
    return actionError(err, "The post could not be added to the queue. Try again.");
  }
}

export async function publishAgainAction(id: string, note?: string): Promise<Answer> {
  try {
    const row = await releasePost(getDb(), await requireActionUser(), id, { via: "screen", again: true, note });
    if (isRefused(row)) return row;
    return done(id, row.state === "waiting" ? "Asked: it waits for a person who can release it." : "Publishing again where it did not go.");
  } catch (err) {
    return actionError(err, "The post could not be published again. Try again.");
  }
}

/** A person's act: no tool does it. */
export async function releaseWaitingPostAction(id: string, input: { at?: string; asAsked: boolean; version: number; asked: string; atShown?: string }): Promise<Answer> {
  try {
    const row = await releaseWaitingPost(getDb(), await requireActionUser(), id, { at: input.asAsked ? undefined : input.at || null, asAsked: input.asAsked, version: input.version, asked: input.asked, atShown: input.atShown });
    if (isRefused(row)) return row;
    return done(id, row.state === "scheduled" ? "Released: it goes at its time." : "Released: it is publishing now.");
  } catch (err) {
    return actionError(err, "The post could not be released. Try again.");
  }
}

/** A person's act: no tool does it. */
export async function sendBackPostAction(id: string, input: { reason: string; version: number; asked: string }): Promise<Answer> {
  try {
    const row = await sendBackPost(getDb(), await requireActionUser(), id, input.reason, { version: input.version, asked: input.asked });
    if (isRefused(row)) return row;
    return done(id, row.said ? `Sent back, with your reason. ${row.said}` : "Sent back, with your reason.");
  } catch (err) {
    return actionError(err, "The post could not be sent back. Try again.");
  }
}

export async function unschedulePostAction(id: string): Promise<Answer> {
  try {
    const row = await unschedulePost(getDb(), await requireActionUser(), id);
    if (isRefused(row)) return row;
    return done(id, "Taken off the schedule: it is a draft again.");
  } catch (err) {
    return actionError(err, "The post could not be taken off the schedule. Try again.");
  }
}

export async function changeTimeAction(id: string, at: string): Promise<Answer> {
  try {
    const when = new Date(at);
    if (!at || Number.isNaN(when.getTime())) return { error: "Choose a day and a time." };
    const moved = await moveCalendarItem(getDb(), await requireActionUser(), "post", id, { at: when }, "screen");
    if (isRefused(moved)) return moved;
    return done(id, moved.said ?? "Its time is changed.");
  } catch (err) {
    return actionError(err, "Its time could not be changed. Try again.");
  }
}

/** A person who looked says so: no tool does. */
export async function resolveTargetAction(id: string, accountId: string, outcome: "published" | "not_published", url?: string): Promise<Answer> {
  try {
    const row = await resolveTarget(getDb(), await requireActionUser(), id, accountId, outcome, url);
    if (isRefused(row)) return row;
    return done(id, outcome === "published" ? "Recorded: it is there." : "Recorded: it is not there. Publish it again when you are ready.");
  } catch (err) {
    return actionError(err, "That could not be recorded. Try again.");
  }
}

/** Once every ten minutes per post. */
export async function readPostResultsAction(id: string): Promise<Answer> {
  try {
    const { readPostResults } = await import("@/lib/social/figures");
    const read = await readPostResults(getDb(), await requireActionUser(), id);
    if (isRefused(read)) return read;
    return done(id, "Read again from each network.");
  } catch (err) {
    return actionError(err, "The figures could not be read. Try again.");
  }
}

/** A person's press only, with no tool: the draft is linked to the post and goes nowhere. */
export async function draftFollowUpAction(postId: string): Promise<Answer & { id?: string }> {
  try {
    const { draftFollowUp } = await import("@/lib/social/follow-up");
    const { screenPresence } = await import("@/lib/studio/material/screen-presence");
    const made = await draftFollowUp(getDb(), await requireActionUser(), postId, { via: "screen", presence: await screenPresence() });
    if (isRefused(made)) return made;
    revalidatePath(`/posts/${postId}`);
    revalidatePath("/posts");
    return { id: made.id };
  } catch (err) {
    return actionError(err, "The follow-up could not be drafted. Try again.");
  }
}

export async function addNoteAction(postId: string, input: { words: string; mentionIds: string[] }): Promise<Answer> {
  try {
    const { addNote } = await import("@/lib/social/notes");
    const done = await addNote(getDb(), await requireActionUser(), postId, { words: input.words, mentionIds: input.mentionIds });
    return isRefused(done) ? done : doneOf(postId);
  } catch (err) {
    return actionError(err, "The note could not be added. Try again.");
  }
}

export async function editNoteAction(noteId: string, input: { words: string; mentionIds: string[] }): Promise<Answer> {
  try {
    const { editNote } = await import("@/lib/social/notes");
    const done = await editNote(getDb(), await requireActionUser(), noteId, { words: input.words, mentionIds: input.mentionIds });
    return isRefused(done) ? done : { notice: "Saved." };
  } catch (err) {
    return actionError(err, "The note could not be changed. Try again.");
  }
}

export async function deleteNoteAction(noteId: string): Promise<Answer> {
  try {
    const { deleteNote } = await import("@/lib/social/notes");
    const done = await deleteNote(getDb(), await requireActionUser(), noteId);
    return isRefused(done) ? done : { notice: "Deleted." };
  } catch (err) {
    return actionError(err, "The note could not be deleted. Try again.");
  }
}

export async function shortenPostLinkAction(postId: string, input: { url?: string; version: number }): Promise<Answer> {
  try {
    const { shortenPostLink, shortWords } = await import("@/lib/social/shorten");
    const done = await shortenPostLink(getDb(), await requireActionUser(), postId, { url: input.url, version: input.version }, "screen");
    if (isRefused(done)) return done;
    return { ...doneOf(postId), notice: `Shortened to ${shortWords(done.short.code)}.` };
  } catch (err) {
    return actionError(err, "The address could not be shortened. Try again.");
  }
}

export async function shortenAddressesAction(postId: string, version: number): Promise<Answer> {
  try {
    const { longAddresses, shortenPostLink, shortPrefixes } = await import("@/lib/social/shorten");
    const { getPost } = await import("@/lib/social/posts");
    const by = await requireActionUser();
    const post = await getPost(getDb(), by, postId);
    if (!post) return { error: "That post is not here any more." };
    let v = version;
    let made = 0;
    for (const url of longAddresses(post, await shortPrefixes(getDb())).filter((u) => u !== post.link?.url)) {
      const done = await shortenPostLink(getDb(), by, postId, { url, version: v }, "screen");
      if (isRefused(done)) return made ? { ...doneOf(postId), error: done.error } : done;
      v = done.post.version;
      made++;
    }
    return { ...doneOf(postId), notice: made === 1 ? "One address shortened." : `${made} addresses shortened.` };
  } catch (err) {
    return actionError(err, "The addresses could not be shortened. Try again.");
  }
}

export async function unshortenPostLinkAction(postId: string, version: number): Promise<Answer> {
  try {
    const { unshortenPostLink } = await import("@/lib/social/shorten");
    const done = await unshortenPostLink(getDb(), await requireActionUser(), postId, { version });
    if (isRefused(done)) return done;
    return { ...doneOf(postId), notice: "The full address is back." };
  } catch (err) {
    return actionError(err, "The full address could not be put back. Try again.");
  }
}

/** The dates are the ones its dialog listed, on the person's clock. */
export async function repeatPostAction(postId: string, input: { every: string; times: number; firstAt: string; zone: string; version: number; note?: string }): Promise<Answer> {
  try {
    const { repeatPost } = await import("@/lib/social/repeats");
    const done = await repeatPost(getDb(), await requireActionUser(), postId, { ...input, via: "screen" });
    if (isRefused(done)) return done;
    revalidatePath("/calendar");
    return { ...doneOf(postId), notice: done.waits ? `Asked: ${done.posts.length} dated posts wait for a person.` : `${done.posts.length} dated posts are scheduled.` };
  } catch (err) {
    return actionError(err, "The post could not be repeated. Try again.");
  }
}

export async function stopRepeatsAction(postId: string): Promise<Answer> {
  try {
    const { stopRepeats } = await import("@/lib/social/repeats");
    const done = await stopRepeats(getDb(), await requireActionUser(), postId);
    if (isRefused(done)) return done;
    revalidatePath("/calendar");
    return { ...doneOf(postId), notice: done.stopped === 1 ? "One repeat is off the schedule: a draft at its time." : `${done.stopped} repeats are off the schedule: drafts at their times.` };
  } catch (err) {
    return actionError(err, "The repeats could not be stopped. Try again.");
  }
}

// One post shown to someone outside, by a person's press.

type LinkAnswer = Answer & { url?: string };

/** Carries the print of the post the page drew. */
export async function createShareLinkAction(postId: string, input: { days: number; seen: string }): Promise<LinkAnswer> {
  try {
    const { createShareLink } = await import("@/lib/social/share-links");
    const made = await createShareLink(getDb(), await requireActionUser(), postId, input, "screen");
    if (isRefused(made)) return made;
    return { ...doneOf(postId), url: made.url ?? undefined };
  } catch (err) {
    return actionError(err, "The link could not be made. Try again.");
  }
}

/** The address is answered once. */
export async function releaseShareLinkAction(linkId: string, input: { seen: string }): Promise<LinkAnswer> {
  try {
    const { releaseShareLink } = await import("@/lib/social/share-links");
    const released = await releaseShareLink(getDb(), await requireActionUser(), linkId, input, "screen");
    if (isRefused(released)) return released;
    return { ...doneOf(released.postId), url: released.url };
  } catch (err) {
    return actionError(err, "The link could not be released. Try again.");
  }
}

export async function refreshShareLinkAction(linkId: string, input: { seen: string }): Promise<Answer> {
  try {
    const { refreshShareLink } = await import("@/lib/social/share-links");
    const done = await refreshShareLink(getDb(), await requireActionUser(), linkId, input, "screen");
    return isRefused(done) ? done : { ...doneOf(done.postId), notice: "They now see the newest version." };
  } catch (err) {
    return actionError(err, "It could not be updated. Try again.");
  }
}

export async function revokeShareLinkAction(linkId: string, input: { reason?: string }): Promise<Answer> {
  try {
    const { revokeShareLink } = await import("@/lib/social/share-links");
    const done = await revokeShareLink(getDb(), await requireActionUser(), linkId, input);
    return isRefused(done) ? done : { ...doneOf(done.postId), notice: "The link is off." };
  } catch (err) {
    return actionError(err, "The link could not be turned off. Try again.");
  }
}

export async function resolveCommentAction(noteId: string, resolved: boolean): Promise<Answer> {
  try {
    const { resolveOutsideNote } = await import("@/lib/social/share-links");
    const done = await resolveOutsideNote(getDb(), await requireActionUser(), noteId, resolved);
    return isRefused(done) ? done : doneOf(done.postId);
  } catch (err) {
    return actionError(err, "The comment could not be changed. Try again.");
  }
}
