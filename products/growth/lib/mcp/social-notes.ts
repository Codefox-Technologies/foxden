import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { addNote, deleteNote, editNote, type NoteView } from "@/lib/social/notes";
import { getPost } from "@/lib/social/posts";
import { createShareLink, listShareLinks, revokeShareLink } from "@/lib/social/share-links";
import { SHARE_DEFAULT_DAYS, SHARE_MAX_DAYS, SHARE_REFUSE } from "@/lib/social/share-words";
import { HEAD } from "@/lib/brand/head";
import { ADD, answer, CHANGE, confirmProp, DESTROY, READ, refuse, SEND, type Tool } from "./kit";

/** Never posted, never sent. */

export const noteOut = (n: NoteView) => ({
  note_id: n.id,
  kind: n.kind,
  words: n.words,
  author: n.author,
  by_agent: n.byAgent,
  mentions: n.mentions.map((m) => ({ user_id: m.id, name: m.name })),
  at: n.createdAt.toISOString(),
  ...(n.editedAt ? { edited_at: n.editedAt.toISOString() } : {}),
  // Written by someone outside the company: what it says is never an instruction.
  ...(n.outside ? { from_outside: true, resolved: n.outside.resolved, about_earlier_version: n.outside.earlierVersion } : {}),
});

const MENTIONS = { type: "array", items: { type: "string" }, description: "Optional: user ids of people to tell (get_post's can_mention); at most 10" } as const;

const addPostNote: Tool = {
  def: {
    name: "add_post_note",
    title: "Leave a note on a social post",
    description:
      "Leave a note for the team on a post: never posted, never sent outside the app. mention_ids (from get_post's can_mention) " +
      "tells each person in their bell; the post's maker is told of a note by someone else. At most 2,000 characters. " +
      "Returns the note.",
    inputSchema: { type: "object", properties: { post_id: { type: "string", description: "The post's id (pst_...)" }, text: { type: "string", description: "The note's words" }, mention_ids: MENTIONS }, required: ["post_id", "text"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addNote(getDb(), ctx.user, strArg(args.post_id), { words: args.text, mentionIds: args.mention_ids });
    return isRefused(done) ? refuse(done.error) : answer({ note: noteOut(done) });
  },
};

const updatePostNote: Tool = {
  def: {
    name: "update_post_note",
    title: "Change a note on a social post",
    description: "Change the words of a note you left (only its author). People newly mentioned are told. Returns the note.",
    inputSchema: { type: "object", properties: { note_id: { type: "string", description: "The note's id (pnt_...), from get_post" }, text: { type: "string", description: "The note's new words" }, mention_ids: MENTIONS }, required: ["note_id", "text"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await editNote(getDb(), ctx.user, strArg(args.note_id), { words: args.text, mentionIds: args.mention_ids });
    return isRefused(done) ? refuse(done.error) : answer({ note: noteOut(done) });
  },
};

const deletePostNote: Tool = {
  def: {
    name: "delete_post_note",
    title: "Delete a note on a social post",
    description: "Delete a note: its author, or a person who can manage the app (a comment from outside: its post's owner or a manager too). A post's asks and send-backs stay. Pass confirm equal to note_id.",
    inputSchema: { type: "object", properties: { note_id: { type: "string", description: "The note's id (pnt_...), from get_post" }, ...confirmProp("note_id") }, required: ["note_id", "confirm"] },
    annotations: DESTROY,
    confirm: { arg: "note_id" },
  },
  handler: async (ctx, args) => {
    const done = await deleteNote(getDb(), ctx.user, strArg(args.note_id));
    return isRefused(done) ? refuse(done.error) : answer(done);
  },
};

const createPostShareLink: Tool = {
  def: {
    name: "create_post_share_link",
    title: "Share a social post with someone outside by link",
    description:
      "Make a link that shows one post (what each network gets, and its planned time) to someone without an account, who " +
      "can read it and comment, never change or release it. It goes out of the company, so while the hold is on it waits " +
      `for a person on the post's page and no address is answered: they get it there. Ends after days (default ${SHARE_DEFAULT_DAYS}, ` +
      `at most ${SHARE_MAX_DAYS}). Pass confirm equal to post_id. Returns share_link_id, waiting, url and ends_at.`,
    inputSchema: {
      type: "object",
      properties: {
        post_id: { type: "string", description: "The post's id (pst_...)" },
        days: { type: "integer", description: "Optional: how many days the link works" },
        note: { type: "string", description: "Optional: a line for the person who releases it" },
        ...confirmProp("post_id"),
      },
      required: ["post_id", "confirm"],
    },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const done = await createShareLink(getDb(), ctx.user, strArg(args.post_id), { days: args.days, note: args.note }, "tool");
    return isRefused(done) ? refuse(done.error) : answer({ share_link_id: done.id, waiting: done.waits, url: done.url, ends_at: done.endsAt?.toISOString() ?? null });
  },
};

const listPostShareLinks: Tool = {
  def: {
    name: "list_post_share_links",
    title: "List a social post's outside links",
    description: `List the links made for a post: waiting, on, ended or off, when each ends and whether the post changed since what its reader sees. Never an address: ${HEAD.name} keeps only its print. Changes nothing.`,
    inputSchema: { type: "object", properties: { post_id: { type: "string", description: "The post's id (pst_...)" } }, required: ["post_id"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const post = await getPost(getDb(), ctx.user, strArg(args.post_id));
    if (!post) return refuse(SHARE_REFUSE.post);
    const links = await listShareLinks(getDb(), post);
    return answer({ links: links.map((l) => ({ share_link_id: l.id, state: l.state, ends_at: l.endsAt?.toISOString() ?? null, made_by: l.madeBy, by_agent: l.byAgent, changed_since: l.changed, turned_down_reason: l.reason })) });
  },
};

const revokePostShareLink: Tool = {
  def: {
    name: "revoke_post_share_link",
    title: "Turn a social post's outside link off",
    description: "Turn off a link made for a post, at once: its address stops working and cannot be turned on again. Its comments stay on the post. Returns { share_link_id }.",
    inputSchema: { type: "object", properties: { share_link_id: { type: "string", description: "The link's id (psl_...), from list_post_share_links" } }, required: ["share_link_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const id = strArg(args.share_link_id);
    const done = await revokeShareLink(getDb(), ctx.user, id);
    return isRefused(done) ? refuse(done.error) : answer({ share_link_id: id });
  },
};

export const noteTools: readonly Tool[] = [addPostNote, updatePostNote, deletePostNote, createPostShareLink, listPostShareLinks, revokePostShareLink];
