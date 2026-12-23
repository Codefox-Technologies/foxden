import type { MentionKind, MentionStatus, Mood } from "@/lib/db/schema/listening";
import { HEAD } from "@/lib/brand/head";

/** Client-safe. */

export const NOTE_MAX = 2_000;

export const MOOD_WORDS: Readonly<Record<Mood, string>> = {
  positive: "Positive",
  neutral: "Neutral",
  negative: "Negative",
  mixed: "Mixed",
  off_topic: "Not about us",
};
export const MOODS = Object.keys(MOOD_WORDS) as Mood[];
export const NOT_READ = "Not read";

export const STATUS_WORDS: Readonly<Record<MentionStatus, string>> = { open: "Open", done: "Done", dismissed: "Not for us" };
export const STATUSES = Object.keys(STATUS_WORDS) as MentionStatus[];

export const KIND_WORDS: Readonly<Record<MentionKind, string>> = {
  comment: "Comments on your posts",
  addressed: "Mentions of your accounts",
  mention: "Heard elsewhere",
  review: "Reviews",
  message: "Private messages",
};

export const answerWaitWords = (n: number): string => (n === 1 ? "open item" : "open items");

export function responseSentence({ waiting, averageMs }: { waiting: number; averageMs: number | null }): string {
  const average = averageMs === null ? "" : ` The first reply takes ${waitWords(averageMs)} on average.`;
  return ` Across the listening inbox, ${waiting} ${waiting === 1 ? "item needs" : "items need"} a first reply.${average}`;
}

export function inboxSentence(c: { forYou: number; others: number; mine: number; unhappyForYou: number }): Array<string | { href: string; count: number; words: string }> {
  const elsewhere = c.others > 0 ? `${c.others} ${c.others === 1 ? "is" : "are"} given to someone else.` : null;
  if (c.forYou === 0) return [elsewhere ? `Nothing open for you. ${elsewhere}` : INBOX_COPY.allDoneTitle];
  const tail: Array<{ href: string; count: number; words: string }> = [];
  if (c.mine > 0) tail.push({ href: "/inbox?who=me", count: c.mine, words: c.mine === 1 ? "is yours" : "are yours" });
  if (c.unhappyForYou > 0) tail.push({ href: "/inbox?mood=negative", count: c.unhappyForYou, words: c.unhappyForYou === 1 ? "is unhappy" : "are unhappy" });
  const out: Array<string | { href: string; count: number; words: string }> = [{ href: "/inbox", count: c.forYou, words: answerWaitWords(c.forYou) }];
  tail.forEach((part, i) => out.push(i === tail.length - 1 ? (tail.length === 1 ? " and " : ", and ") : ", ", part));
  out.push(".");
  if (elsewhere) out.push(` ${c.others} more ${c.others === 1 ? "is" : "are"} given to someone else.`);
  return out;
}

export const INBOX_COPY = {
  title: "Inbox",
  needsAnswer: "Needs an answer",
  needsAnswerAside: "Comments on your posts and mentions of your accounts.",
  mentions: "Mentions",
  mentionsAside: "What was heard about you elsewhere, as your watch list sends it.",
  done: "Done",
  dismissed: "Not for us",
  open: "Open",
  mine: "Mine",
  everything: "Everything heard",
  heardLede: (days: number) => `Heard in the last ${days} days.`,
  goLabel: "Open",
  emptyTitle: "Nothing open for you.",
  emptyHint: "Comments and mentions land here as they are heard.",
  mentionsEmptyTitle: "No mentions wait.",
  mentionsEmptyHint: "Mentions your watch list sends to the inbox land here.",
  nothingHeardTitle: `Nothing heard yet`,
  nothingHeard: "Choose what to listen for, and which sources to read.",
  allDoneTitle: "Nothing waits for an answer.",
  doneEmpty: "Nothing is done yet.",
  dismissedEmpty: "Nothing was put aside as not for us.",
  doneLede: "Done, newest first;",
  dismissedLede: "Put aside as not for us, newest first;",
  doneBy: (name: string) => `Done by ${name}`,
  dismissedBy: (name: string) => `Put aside by ${name}`,
  noMatchTitle: "Nothing matches",
  noMatchHint: "Clear the filter to see every item.",
  lastRead: "Last read",
  inboxColumn: "Inbox",
  neverRead: "Not read yet",
  more: (n: number) => `${n} more wait: narrow the list with the filter.`,
  waiting: (words: string) => `Waiting ${words}`,
  assignedTo: (name: string) => `Given to ${name}`,
  replyWaits: (decide: boolean) => (decide ? "A reply waits for you" : "A reply waits for a person"),
  nobody: "Nobody",
  me: "Me",
  setBy: (name: string) => `Set by ${name}`,
  aiReading: "The AI's reading",
  aiProvenance: "The AI's reading of the words; it can be wrong.",
  aiCanBeWrong: "The AI read this from the words; it can be wrong.",
  aiKept: (mood: string) => `The AI read it as ${mood.toLowerCase()}.`,
  notReadLine: "Nobody has read its mood yet.",
  headlineOnly: "The AI read this from the headline alone, since the news gives no words; it can be wrong.",
  wordsGone: "Its words have gone, as the keeping rule says. The link and the counts stay.",
  linkedinWindow: "LinkedIn lets apps keep a comment's words for 48 hours.",
  deletedAtSource: "Deleted where it was written: its words have gone.",
  noAuthor: "Meta did not say who wrote this.",
  noteLabel: "Internal note",
  notePlaceholder: "A note for the team. It is never sent.",
  noteSaved: "Note added.",
  markDone: "Mark done",
  markedDone: "Marked done.",
  openAgain: "Open again",
  openedAgain: "Opened again.",
  assign: "Assign",
  assigned: (name: string) => `Given to ${name}.`,
  unassigned: "Given to nobody.",
  moreMenu: "More",
  moveIn: "Move to the inbox",
  moodColumn: "Mood (AI)",
  whoWhen: "Who, and when",
  viaGdelt: "via GDELT",
  movedIn: "Moved to the inbox.",
  dismiss: "Not for us",
  dismissedDone: "Put aside: not for us.",
  forget: "Forget this author",
  forgotten: "Forgotten: everything heard from them is deleted, and their posts are never collected again.",
  changeMood: "Change",
  moodSaved: "Mood saved.",
  openOn: (where: string) => `Open on ${where}`,
  answerElsewhere: (where: string) => `Answer it on ${where}: it cannot be posted from here.`,
  gdelt: "Found through the GDELT Project",
  heard: "Heard",
  watchItems: "Watch items",
  whatItHad: "What it had when heard",
  done_: "What was done",
  alsoOn: (where: string) => `Also on ${where}`,
  thread: "The conversation",
  yourPost: "Your post",
  replyingTo: "Replying to",
  keysHint: "J and K: next; D: done; A: assign",
  exportLabel: "Export",
  exportLine: "A CSV of the filtered list: when, source, who wrote it and what, watch items, mood and who set it, and the address (never words or names a source's terms keep short).",
  followers: (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "follower" : "followers"}`,
  exportLineLeftOut: "A CSV of the filtered list: when, source, watch items, mood and who set it, and the address. Settings, Listening leaves out the words and the authors.",
  inInbox: "In the inbox",
  notInInbox: "Not in the inbox",
} as const;

export const forgetWords = (shownAs: string) => ({
  title: `Forget ${shownAs}?`,
  message: `Delete everything heard from ${shownAs}, and their name and words from its alerts and notices, and never collect their posts again? Use this when they ask you to, or when they should not be in your lists. A quote of them in a draft, a template or an email not yet sent goes too (a send under way pauses for a person to resume it), and so do they from an alert not yet posted to Slack, Teams or a webhook. What already left ${HEAD.place} stays: leads or notes in Customers (remove them there), exports, an email sent or sent in part (for the people it already reached, and it leaves the public archive), a published post, and alerts already posted to Slack, Teams or a webhook.`,
  confirm: "Forget them",
});

export const INBOX_REFUSE = {
  notFound: "That item does not exist.",
  noteEmpty: "Write the note first.",
  noteLong: `A note is at most ${NOTE_MAX.toLocaleString("en-GB")} characters.`,
  assignee: `That person cannot use ${HEAD.name}.`,
  status: "Choose open, done or dismissed.",
  mood: "Choose positive, neutral, negative, mixed or off_topic (not about us).",
  about: "That watch item did not match this mention: choose one that did, or none.",
  noAuthor: "This came from a news site or a feed, not a person: there is no author to forget.",
  noMetaAuthor: "Meta did not say who wrote this, so there is no author to forget.",
  shape: "That is not a list of the choices offered.",
  cursor: "That page cursor is not one this list gave.",
  range: "Give from and to as dates or ISO 8601 instants, from before to.",
} as const;

export function waitWords(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)} days`;
}

/** Null for anything but an http or https address, which then stays words. */
export const webHref = (url: string | null | undefined): string | null => (url && /^https?:\/\//i.test(url) ? url : null);
