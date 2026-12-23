import { HEAD } from "@/lib/brand/head";

export const IMPORT_WORDS = {
  markdownAbout: "Headings, paragraphs, lists, links, pictures on a line of their own, quotes and rules come in as the email's own blocks, after the chosen block. Nothing is kept until you save.",
  htmlAbout:
    "An email from another app (a Mailchimp or listmonk export, say) comes in as one HTML block, cleaned: its head and style blocks are dropped, its words, tables, links and pictures kept. It takes the place of the blocks in this email.",
  nothing: "Nothing in it could come in as a block.",
  added: (n: number) => `${n === 1 ? "A block was" : `${n} blocks were`} added. Undo takes ${n === 1 ? "it" : "them"} out.`,
  htmlIn: "The email is one HTML block now. Undo brings the old blocks back.",
  footer: "Your footer and the unsubscribe link are added for you; take out the old footer if the import brought one.",
  replaces: (n: number) => `This replaces the ${n === 1 ? "block" : `${n} blocks`} in this email with the one you pasted. Undo brings ${n === 1 ? "it" : "them"} back.`,
} as const;

export const ARCHIVE_GONE = {
  title: "This page is not here",
  description: "The archive you were sent to is not shown now, or the address is not quite right.",
} as const;

export const ARCHIVE_PAGE_WORDS = {
  signUp: "Get it by email",
  empty: "Nothing is shown here yet.",
  newer: "Newer emails",
  older: "Older emails",
  feed: "Follow with a feed reader",
  foot: (company: string, topic: string) => `This page is ${company}'s: the emails they sent to people who subscribed to ${topic}. It never asks for a password or a payment.`,
} as const;

export const ARCHIVE_SCREEN_WORDS = {
  about: "Your sent emails, on a public page per topic, for the people you choose to show them to.",
  noTopicsTitle: "Make a topic first",
  noTopicsHint: "Each topic has its own archive: the emails sent to its readers, shown on a page anyone with the address can open.",
  manageOnly: `A person who can manage ${HEAD.place} changes this archive.`,
  addressFixed: "The address stays as it is while an email shows here: links to it would stop working.",
} as const;
