import { HEAD } from "@/lib/brand/head";

/** Client-safe. */

export const SHARE_DAYS = [7, 14, 30, 90] as const;
export const SHARE_DEFAULT_DAYS = 14;
export const SHARE_MAX_DAYS = 90;
export const SHARE_LIMITS = { name: 80, words: 2000, note: 500, reason: 500, liveLinks: 10, commentsPerLink: 200 } as const;

export const SHARE_REFUSE = {
  notFound: "That link is not here any more.",
  post: "That post is not here any more.",
  who: "Only its owner shares a post on a person's own account.",
  nothing: "Choose an account for the post first: there is nothing to show yet.",
  days: `Choose how many days the link works, from 1 to ${SHARE_MAX_DAYS}.`,
  note: `Keep the note under ${SHARE_LIMITS.note} characters.`,
  many: `This post already has ${SHARE_LIMITS.liveLinks} links. Turn one off first.`,
  stale: "The post changed since this page was drawn. Look at it again, then share it.",
  notWaiting: "This link no longer waits.",
  notLive: "This link is no longer on.",
  person: `A person shares it, on the post's page in ${HEAD.name}.`,
  reason: "Say why it is turned down.",
} as const;

export const COMMENT_REFUSE = {
  name: "Add your name.",
  longName: `Keep your name under ${SHARE_LIMITS.name} characters.`,
  words: "Write your comment first.",
  long: `Keep a comment under ${SHARE_LIMITS.words.toLocaleString("en-GB")} characters.`,
  fast: "Too many comments from here. Wait a minute, then try again.",
  full: "This link has all the comments it can take.",
  dead: "This link does not work any more.",
} as const;
