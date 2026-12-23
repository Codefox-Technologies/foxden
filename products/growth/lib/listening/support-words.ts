import { HEAD } from "@/lib/brand/head";
import { OWN_LINE_MAX } from "./fennec-words";

/** Client-safe. */

export const SUPPORT_COPY = {
  hand: "Hand to support",
  title: "Hand over to Support",
  sentence: `This opens a conversation in Support with what they wrote, the link to it and your name. The support team answers there: ${HEAD.place} sends them nothing.`,
  /** For a source whose terms keep what was written short: Culpeo gets the links only. */
  termsSentence: `This opens a conversation in Support with the link to what was written, the link to this item and your name. This source's terms keep what was written, and who wrote it, out of Support: type the name if you know it. The support team answers there: ${HEAD.place} sends them nothing.`,
  name: "Name",
  email: "Email",
  emailHint: "Only an address they gave you. Support's reply reaches them by email only when there is one.",
  ownLine: "A line of your own",
  ownLineHint: "Optional. Support reads it first.",
  handIt: "Hand it over",
  cancel: "Cancel",
  handed: (inbox: string) => `Handed to support, in ${inbox}.`,
  handedAgain: "Already with support: the same conversation.",
  fact: "With support",
} as const;

export const SUPPORT_REFUSE = {
  alone: "Culpeo is not linked, so nothing can be handed to support.",
  name: "Give the person a name: what they wrote no longer carries one.",
  nameTerms: "Give the person a name: this source's terms keep what was written and who wrote it out of Culpeo.",
  nameLong: "A name is at most 200 characters.",
  email: "That email address does not look right. Leave it blank unless they gave you one.",
  ownLine: `A line of your own is at most ${OWN_LINE_MAX.toLocaleString("en-GB")} characters.`,
  noLink: "This mention has no web address to send to Culpeo.",
  absent: "This Culpeo is from before hand-overs: update it first.",
  refused: "Culpeo refused the link's secret. Check it is the same on both sides.",
  unreachable: "Culpeo did not answer.",
  unreadable: `${HEAD.name} could not read what Culpeo answered.`,
  failed: (why: string) => `${why} Nothing was handed over; try again in a moment.`,
} as const;
