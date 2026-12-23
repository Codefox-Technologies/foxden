import { HEAD } from "@/lib/brand/head";

/** Client-safe. */

export const OWN_LINE_MAX = 500;

export const FENNEC_COPY = {
  /**
   * Running alone (no link to Fennec): what the item's More menu says instead of the two actions, and what
   * the tools answer.
   */
  alone: "Link Fennec on Settings, Connections to make leads from mentions",
  aloneHref: "/settings/connections#fennec",
  makeLead: "Make a lead",
  leadTitle: "Make a lead in Customers",
  /** For those sources, in place of `leadSentence` (which promises the words and the profile). */
  leadTermsSentence: "This makes a lead in Customers, owned by you, with the link to what was written and to this item. This source's terms keep what was written, and who wrote it, out of Customers: type the name if you know it.",
  /** For those sources (the note has no name to type). */
  noteTermsLine: "This source's terms keep what was written, and who wrote it, short: the note gets the link to it and to this item only.",
  leadSentence:
    "This puts what they wrote, their name and their public profile into Customers as a lead, owned by you. Use it for someone who asked for something (a price, a demo, help), not to file everyone who mentions you.",
  name: "Name",
  company: "Company",
  email: "Email",
  emailHint: "Only an address they gave you: one is never guessed.",
  makeTheLead: "Make the lead",
  leadMade: "Lead made in Customers.",
  leadAgain: "Already a lead in Customers: the same lead.",
  /** A typed address Fennec already had an open lead for: the mention joined that lead. */
  leadJoined: "Added to their open lead in Customers.",
  addNote: "Add a note to a contact",
  noteTitle: "Add a note to a contact in Customers",
  noteSentence: "This puts a note on this person in Customers, with what was written, the link to it and who heard it. Only contacts that come from Customers can be picked.",
  contact: "Contact",
  contactPlaceholder: "Search by name or company",
  noContacts: "No contact from Customers matches.",
  ownLine: "A line of your own",
  ownLineHint: "Optional. It goes first in the note.",
  addTheNote: "Add the note",
  noted: (name: string) => `Noted on ${name} in Customers.`,
  notedAgain: (name: string) => `Already noted on ${name} in Customers for this mention.`,
  leadFact: "Lead in Customers",
  notedFact: (name: string | null) => (name ? `Noted on ${name} in Customers` : "Noted on a contact in Customers"),
  cancel: "Cancel",
} as const;

export const FENNEC_REFUSE = {
  name: "Give the lead a name: what they wrote no longer carries one.",
  nameTerms: "Give the lead a name: this source's terms keep what was written and who wrote it out of Fennec.",
  nameLong: "A name is at most 200 characters.",
  companyLong: "A company is at most 300 characters.",
  email: "That email address does not look right. Leave it blank unless they gave you one.",
  ownLine: `A line of your own is at most ${OWN_LINE_MAX.toLocaleString("en-GB")} characters.`,
  contact: `A note can go only on a contact ${HEAD.name} mirrors from Fennec: pick one of them.`,
  /** The same refusal as a tool says it, naming where the contacts are listed. */
  contactTool: `A note can go only on a contact ${HEAD.name} mirrors from Fennec: pick one from list_contacts (origin fennec).`,
  contactGone: "Fennec no longer has this contact, so no note was made.",
  noLink: "This mention has no web address to send to Fennec.",
  /**
   * Fennec answered 400: it could not read what was sent (a value past its limits), which a secret would
   * not cause.
   */
  unread: `Fennec could not take what ${HEAD.name} sent for this mention.`,
  lead: (why: string) => `${why} No lead was made in Fennec; try again in a moment.`,
  note: (why: string) => `${why} No note was made in Fennec; try again in a moment.`,
} as const;
