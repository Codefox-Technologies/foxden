import { INSTANT_WITH_OFFSET, TIME_HOW } from "@/lib/social/words";
import { iso, strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { getDb } from "@/lib/db/client";
import { readPostResults } from "@/lib/social/figures";
import { setStandoutTimes, TIMES_MAX, TIMES_MIN } from "@/lib/social/standout";
import { standoutOut } from "./social-standout";
import { releasePost, unschedulePost } from "@/lib/social/release";
import { getPost } from "@/lib/social/posts";
import type { PostRow } from "@/lib/social/posts";
import { answer, CHANGE, confirmProp, OUTWARD, READ, refuse, SEND, type Tool } from "./kit";
import { postOut } from "./social-posts";

/**
 * While the hold is on (and always for a post with a LinkedIn target), `publish_post`, `schedule_post` and
 * `publish_post_again` ask instead. No tool releases or sends back an ask. Taking a post off the schedule is never
 * held.
 */

const POST_ID = { type: "string", description: "The post's id (pst_...), from list_posts or create_post" } as const;
const NOTE = { type: "string", description: "Optional: why it should go, for the person who decides (when it asks)" } as const;
const VERSION = { type: "integer", description: "Optional: the version get_post answered; refused, with nothing sent, if the post changed since" } as const;

const out = (p: PostRow) => ({
  post_id: p.id,
  state: p.state,
  waits: p.state === "waiting",
  ...(p.state === "waiting" ? { asked_for: iso(p.askedFor), said: "It waits for a person, who releases it or sends it back on its page." } : {}),
  ...(p.state === "scheduled" ? { goes_at: iso(p.publishAt) } : {}),
});

const publishPost: Tool = {
  def: {
    name: "publish_post",
    title: "Publish a social post now",
    description:
      "Publish a post now to its accounts (check_post first). While the hold is on, or when it goes to LinkedIn, it asks " +
      "instead: the post waits for a person (a manager, or for a person's own post its owner) who releases it on its " +
      "page. Once people have seen a post it cannot be called back. Pass confirm equal to post_id. Returns { post_id, state, waits }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, note: NOTE, version: VERSION, ...confirmProp("post_id") }, required: ["post_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const done = await releasePost(getDb(), ctx.user, strArg(args.post_id), { note: args.note, version: typeof args.version === "number" ? args.version : undefined, via: "tool" });
    return isRefused(done) ? refuse(done.error) : answer(out(done));
  },
};

const schedulePost: Tool = {
  def: {
    name: "schedule_post",
    title: "Schedule a social post",
    description:
      "Schedule a post to Bluesky, Mastodon, LinkedIn, Facebook or Instagram for a time (tomorrow at nine; at least a minute and at most a year ahead), or give a scheduled post a new time. While " +
      "the hold is on, or when it goes to LinkedIn, it asks instead: the post waits for a person, with the time asked for. " +
      "Pass confirm equal to post_id. Returns { post_id, state, waits, goes_at }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, at: { type: "string", description: "When it goes: an ISO 8601 instant with its offset" }, note: NOTE, version: VERSION, ...confirmProp("post_id") }, required: ["post_id", "at", "confirm"] },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const db = getDb();
    const post = await getPost(db, ctx.user, strArg(args.post_id));
    if (post?.state === "scheduled") {
      const { moveCalendarItem } = await import("@/lib/social/calendar");
      const at = typeof args.at === "string" && INSTANT_WITH_OFFSET.test(args.at.trim()) ? new Date(args.at.trim()) : null;
      if (!at || Number.isNaN(at.getTime())) return refuse(TIME_HOW);
      const moved = await moveCalendarItem(db, ctx.user, "post", post.id, { at }, "tool");
      if (isRefused(moved)) return refuse(moved.error);
      const { postRow } = await import("@/lib/social/posts");
      return answer({ ...out((await postRow(db, post.id))!), ...(moved.said ? { said: moved.said } : {}) });
    }
    if (args.at === undefined || args.at === "") return refuse("Give the time it goes at: at, an instant with its offset. publish_post publishes now.");
    const done = await releasePost(db, ctx.user, strArg(args.post_id), { at: args.at, note: args.note, version: typeof args.version === "number" ? args.version : undefined, via: "tool" });
    return isRefused(done) ? refuse(done.error) : answer(out(done));
  },
};

const publishAgain: Tool = {
  def: {
    name: "publish_post_again",
    title: "Publish a post again where it did not go",
    description:
      "Publish a post published in part, or one that did not go, again to the accounts it did not reach, and only those, " +
      "each under a fresh key (a line \"not known\" is a person's to settle, on the post's page). While the hold " +
      "is on, or for LinkedIn, it asks instead. Pass confirm equal to post_id. Returns { post_id, state, waits }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, note: NOTE, ...confirmProp("post_id") }, required: ["post_id", "confirm"] },
    annotations: SEND,
    confirm: { arg: "post_id" },
  },
  handler: async (ctx, args) => {
    const done = await releasePost(getDb(), ctx.user, strArg(args.post_id), { note: args.note, via: "tool", again: true });
    return isRefused(done) ? refuse(done.error) : answer(out(done));
  },
};

const unschedulePostTool: Tool = {
  def: {
    name: "unschedule_post",
    title: "Take a social post off the schedule",
    description: "Take a scheduled post off the schedule, back to a draft (its planned time kept on the calendar). Stopping is never held: anyone who may edit it may. Returns { post_id, state }.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await unschedulePost(getDb(), ctx.user, strArg(args.post_id));
    return isRefused(done) ? refuse(done.error) : answer(out(done));
  },
};

const readPostResultsTool: Tool = {
  def: {
    name: "read_post_results",
    title: "Read how a post did now",
    description:
      "Read a published post's figures from each network now (likes, reposts, favourites, impressions: each network's own, " +
      "never added together), once every ten minutes per post; they are also read by themselves an hour, a day, a week " +
      "and a month after it went. Publishes nothing. Returns the post's targets with their figures and when they were read.",
    inputSchema: { type: "object", properties: { post_id: POST_ID }, required: ["post_id"] },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    const done = await readPostResults(getDb(), ctx.user, strArg(args.post_id));
    if (isRefused(done)) return refuse(done.error);
    const post = (await getPost(getDb(), ctx.user, strArg(args.post_id)))!;
    return answer({ post_id: post.id, targets: postOut(post).targets, ...(await standoutOut(post.id)) });
  },
};

const setPostAlertsTool: Tool = {
  def: {
    name: "set_post_alerts",
    title: "Change when authors hear a post is doing well",
    description:
      "Set how many times its account's usual (earlier posts, at the same age, on the same network) a published post must " +
      "reach before its author is told in the bell, once per post per network; 0 turns it off. 2 unless changed. Only a " +
      "person who can manage Growth. Publishes nothing. Returns { times }.",
    inputSchema: { type: "object", properties: { times: { type: "number", description: `From ${TIMES_MIN} to ${TIMES_MAX}, or 0 for off` } }, required: ["times"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await setStandoutTimes(getDb(), ctx.user, args.times);
    return isRefused(done) ? refuse(done.error) : answer(done);
  },
};

const markPostedByHandTool: Tool = {
  def: {
    name: "mark_posted_by_hand",
    title: "Mark a post as posted by hand",
    description:
      "Always refused, whoever's connection it is: a person marks a line posted by hand on the post's page, never through a " +
      "tool, a person's own assistant included. The refusal gives the line's address on the post's page. get_post and " +
      "list_waiting read the lines due by hand.",
    inputSchema: { type: "object", properties: { post_id: POST_ID, account_id: { type: "string", description: "The line's account (get_post's targets)" }, link: { type: "string", description: "Optional: the live post's https address" } }, required: ["post_id", "account_id"] },
    // It always refuses, so it changes nothing: read only.
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const { markPostedByHand } = await import("@/lib/social/by-hand");
    const done = await markPostedByHand(getDb(), ctx.user, strArg(args.post_id), strArg(args.account_id), { url: args.link, via: "tool" });
    if (isRefused(done)) return refuse(done.error);
    const post = (await getPost(getDb(), ctx.user, strArg(args.post_id)))!;
    return answer({ post: postOut(post), figures_read: done.figures });
  },
};

export const publishTools: readonly Tool[] = [publishPost, schedulePost, publishAgain, unschedulePostTool, readPostResultsTool, setPostAlertsTool, markPostedByHandTool];
