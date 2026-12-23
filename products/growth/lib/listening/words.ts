import type { AnswerBy, ToInbox, WatchKind, WatchState } from "@/lib/db/schema/listening";
import { HEAD } from "@/lib/brand/head";
import { WATCH_LIMITS } from "./terms";

/** Client-safe. */

export const WATCH_KINDS: ReadonlyArray<{ kind: WatchKind; group: string; choice: string }> = [
  { kind: "company", group: "Your company", choice: "Your company" },
  { kind: "product", group: "Your products", choice: "A product" },
  { kind: "rival", group: "Rivals", choice: "A rival" },
  { kind: "topic", group: "Topics", choice: "A topic" },
];

export const TO_INBOX_WORDS: Readonly<Record<ToInbox, { choice: string; line: string }>> = {
  all: { choice: "Every mention to the inbox", line: "To the inbox: every mention" },
  intents: { choice: "Only selected intents", line: "To the inbox by intent" },
  unhappy: { choice: "Only unhappy ones", line: "To the inbox: only unhappy ones" },
  none: { choice: "Counted only", line: "Counted only" },
};

export const TO_INBOX_DEFAULT: Readonly<Record<WatchKind, ToInbox>> = { company: "all", product: "all", rival: "none", topic: "none" };

export const WATCH_STATE_WORDS: Readonly<Record<WatchState, string>> = { on: "On", paused: "Paused", archived: "Archived" };

export const WATCH_COPY = {
  title: "Watch list",
  description: "What to listen for: your company, your products, your rivals and your topics.",
  add: "Add to the watch list",
  newLine: "Say what to listen for and where its mentions go. Nothing is collected about anyone until you save it.",
  lede: "What is listened for on every open source; each word is searched about every 15 minutes.",
  used: (n: number, wordLimit: number) => `${n} of ${wordLimit} ${wordLimit === 1 ? "word" : "words"}`,
  usedLabel: "Words on the watch list",
  limit: (itemLimit: number, wordLimit: number) =>
    `Up to ${itemLimit} ${itemLimit === 1 ? "item" : "items"} can be on at once, with ${wordLimit} ${wordLimit === 1 ? "word" : "words"} in total. Pause an item to make room.`,
  empty: "Choose the words to listen for: your company, your products, your rivals and your topics.",
  suggested: "A suggestion from your company's name and its accounts. Nothing is collected until you save it.",
  unhappyNeedsAi: "With the AI off, an item set to only unhappy ones reaches the inbox only when a person sets a mood.",
  accountsHint: "A mention of one counts, and lands in Needs an answer.",
  termsHint: "A word, a \"quoted phrase\", a #hashtag, a web address such as larkmoor-supply.example, or an @handle. Press Enter after each.",
  ruleOutHint: "A mention holding one of these never counts for this item, such as Larkmoor Hotel.",
  languagesHint: "Empty for any language.",
  sourcesHint: "Empty for every source that is on.",
  andMore: (n: number) => `and ${n} more`,
  sevenDays: (n: number) => `${n} in 7 days`,
  fortnight: "Mentions a day, the last 14 days",
  fortnightFigures: (total: number, most: number) => `${total.toLocaleString("en-GB")} in all, at most ${most.toLocaleString("en-GB")} on one day.`,
  saved: "Saved.",
  nothingChanged: "Nothing changed.",
  paused: "Paused: nothing is heard for it until it is resumed.",
  archived: "Archived: nothing is heard for it, and its counts stay.",
  archivedGroup: (n: number) => (n === 1 ? "1 archived item" : `${n} archived items`),
  allArchived: "Everything on the watch list is archived: nothing is heard until an item is turned back on.",
  turnOn: "Turn it back on",
} as const;

export const WATCH_REFUSE = {
  notFound: "That watch item does not exist.",
  kind: "Choose what it is: your company, a product, a rival or a topic.",
  name: "Give it a name.",
  nameLong: `A name is at most ${WATCH_LIMITS.name} characters.`,
  noTerms: "Give it at least one word that counts.",
  tooManyTerms: `An item holds at most ${WATCH_LIMITS.wordsPerItem} words.`,
  noLetters: (t: string) => `"${t}" has no letter or digit in it, so it would match nothing you meant. Add the word it belongs to.`,
  termLong: (t: string) => `"${t.slice(0, 20)}..." is longer than ${WATCH_LIMITS.wordChars} characters.`,
  tooManyRuleOuts: `An item holds at most ${WATCH_LIMITS.ruleOuts} words that never count.`,
  wordsInAll: (used: number, limit: number) => `The watch list would hold ${used} words. It holds ${limit} at most across the items that are on. Pause or archive one first.`,
  itemsOn: (limit: number) => `At most ${limit} ${limit === 1 ? "item" : "items"} can be on at once. Pause or archive one first.`,
  toInbox: "Choose where its mentions go: every mention, only unhappy ones, selected intents or counted only.",
  state: "Choose on, paused or archived.",
  accounts: "Only the company's own connected accounts can be chosen.",
  accountsKind: "Only your company's item takes the company's accounts.",
  language: (l: string) => `"${l}" is not a language code, such as en or de.`,
  source: (s: string) => `"${s}" is not one of the sources.`,
  shape: "That is not a list of words.",
} as const;

export const ANSWER_BY_WORDS: Readonly<Record<AnswerBy, string>> = {
  anyone: `Anyone who can use ${HEAD.name}`,
  managers: `Only people who can manage ${HEAD.name}`,
};

/** Stored as 0 days: kept until it is deleted where it was written or its author is forgotten. */
export const UNTIL_DELETED = 0;
export const KEEP_DAYS = [30, 90, 180, 365, UNTIL_DELETED] as const;
export const DEFAULT_KEEP_DAYS = 365;
export const keepWords = (days: number): string => (days === UNTIL_DELETED ? "Until deleted" : `${days} days`);

export function durationWords(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}
/** "Until deleted" is a hundred years, so every date sum stays a date. */
export const keepingDays = (days: number): number => (days === UNTIL_DELETED ? 36_500 : days);

export const SETTINGS_COPY = {
  aiTitle: "The AI",
  aiLine: `The AI goes through Foxden Admin, which counts it under this app's limit there. This limit is the listening share of it.`,
  aiSwitch: "Read the mood of mentions with AI",
  aiLimit: "Monthly limit",
  aiPerItem: "Read at most this many mentions a watch item a day before sampling",
  keepTitle: "Keeping what people wrote",
  keepLine: `After this, the words, names and handles go and the counts stay. Some sources ask for less (LinkedIn and Reddit: see Sources), and anything deleted where it was written goes from ${HEAD.name} when it next checks (every hour, oldest first). Alerts and bell notices lose what was written and who wrote it when it goes here. Copies that left ${HEAD.name} (exports, leads and notes in Fennec, published posts) are beyond Forget this author and this keeping period.`,
  keepLabel: "Keep what people wrote for",
  keepHint: "A longer period, or Until deleted, applies to what is heard from now on; a shorter one also shortens what is held now.",
  exportSwitch: "Exports leave out words and authors",
  exportHint: "On, the Mentions export carries when, where, the watch items and the mood, never what was written or who wrote it.",
  nameOnlySwitch: "Show nothing about authors but name and handle",
  nameOnlyHint: "On, follower counts are neither shown nor used to order a list (Bluesky and Mastodon give them).",
  answerTitle: "Answering",
  answerLine: "Who may answer as the company from an inbox item, and how long an answer may wait.",
  answerBy: "Who may answer as the company",
  replyLine: "Reply line",
  replyLineHint: "Past this, an item's wait shows in amber.",
  breach: "Breach",
  breachHint: "Past this, an item's wait shows in red, and the waiting alert can tell someone.",
  fennecTitle: "Fennec",
  fennecLine: "Leads made from mentions go to Fennec with this lead source.",
  leadSource: "Lead source for leads made from mentions",
  leadSourceHint: "Blank sends none. Fennec keeps it only if it is on Fennec's own list.",
  forgottenTitle: "Forgotten authors",
  forgottenLine: "People whose posts are never collected again, by source and handle. Remove one to collect their posts again.",
  forgottenNone: "Nobody has been forgotten.",
  forgottenRemove: "Collect their posts again",
  readOnly: `A person who can manage ${HEAD.name} changes these.`,
} as const;

export const SETTINGS_REFUSE = {
  watchItemsLimit: "Enter a whole number from 1 to 2,147,483,647 for the active item limit.",
  watchWordsLimit: "Enter a whole number from 1 to 2,147,483,647 for the watch list word limit.",
  itemsInUse: (used: number) => `${used} watch items are on. Pause or archive items before lowering the limit.`,
  wordsInUse: (used: number) => `Active watch items use ${used} words. Remove words or pause or archive items before lowering the limit.`,
  keepDays: "Keep what people wrote for 30, 90, 180 or 365 days, or until deleted (0).",
  answerBy: `Choose anyone who can use ${HEAD.name}, or only people who can manage it.`,
  exportLeaveOutWho: "Exports leave out words and authors: on or off.",
  authorsNameOnly: "Show nothing about authors but name and handle: on or off.",
  aiOn: "The AI switch is on or off.",
  aiLimit: "The monthly limit is an amount in USD from 0 to 1,000.",
  aiPerItem: "Read between 1 and 10,000 mentions a watch item a day.",
  replyLine: "The reply line is from 15 minutes to 7 days.",
  breach: "The breach is from 30 minutes to 30 days.",
  order: "The breach comes after the reply line.",
  leadSource: "A lead source is at most 80 characters.",
  forgottenNotFound: "That author is not on the forgotten list.",
} as const;
