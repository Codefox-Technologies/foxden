import { HEAD } from "@/lib/brand/head";

/** Client-safe. */
export const OWN_WORDS = {
  title: "Your own channels",
  line: `Read comments, mentions, reviews and message alerts on connected company accounts where supported. Private conversations stay in the posting service. Personal accounts are never read.`,
  reading: "Reading comments, replies and mentions",
  readingOff: "Not read: switched off",
  needsPermission: "Needs one more permission: reconnect it",
  needsPermissionRow: "Reading comments needs one more permission: reconnect",
  answerPermission: "Answering needs one more permission: reconnect it",
  metaPermissions: "Meta's comment permissions are not on this app: see the steps on Settings, Connections",
  linkedinProfile: "LinkedIn lets apps read comments on pages, not on personal profiles",
  broken: "Not read while the account needs reconnecting",
  notRead: "This account's comments are not read from here.",
  notReadHere: "Not read from here:",
  failing: (since: string) => `Not answering since ${since}`,
  every: (minutes: number) => (minutes === 1 ? "Read every minute" : `Read every ${minutes} minutes`),
  lastRead: "Read",
  neverRead: "Not read yet",
  noAccounts: "No company account is connected. Connect one on Settings, Social accounts, and its comments and mentions are read here.",
  switchLabel: (handle: string) => `Read the company inbox on ${handle}`,
  on: "Reading switched on.",
  off: "Reading switched off: nothing more is heard from it.",
  readAgain: "Read it again",
  readAgainDone: "Read again: its words are kept from now, as the network allows.",
} as const;

export const OWN_REFUSE = {
  notCompany: "Only the company's own connected accounts are read. People's own accounts never are.",
  notFound: "That account is not connected.",
  on: "Say on or off.",
  againNotOwn: `Only an item from the company's own channels can be read again from here.`,
  againGone: "The network no longer has it: it was deleted or hidden where it was written.",
  againNot: `This network's items are not read again from ${HEAD.name}.`,
} as const;
