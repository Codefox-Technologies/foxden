import type { ServiceId } from "./services";

/** Client-safe. LinkedIn's Documents API takes 100 MB and 300 pages; a title is needed. */
export const DOCUMENT_MAX_BYTES = 100_000_000;
export const DOCUMENT_MAX_PAGES = 300;
export const DOCUMENT_TITLE_MAX = 400;
export const DOCUMENT_NAME_MAX = 120;

/** Their own documentation says they send a PDF to LinkedIn. */
export const SENDS_PDF: readonly ServiceId[] = ["zernio", "outstand", "upload_post"];

export const DOCUMENT_REFUSE = {
  notPdf: "Choose a PDF file: other kinds of file are not taken.",
  empty: "That file is empty.",
  size: `That PDF is over 100 MB, the most LinkedIn takes. Make it smaller.`,
  pages: (n: number) => `That PDF has ${n} pages; LinkedIn takes at most ${DOCUMENT_MAX_PAGES}.`,
  password: "That PDF is protected with a password: save it without one.",
  unreadable: "That PDF could not be read. Export it again and upload the new file.",
  notFound: "That PDF is no longer kept: upload it again.",
  alone: "A post carries pictures, one video or one PDF, never a mix: remove the others.",
  titleLong: `A document title is at most ${DOCUMENT_TITLE_MAX} characters.`,
  titleMissing: "LinkedIn needs a title for the document: give the PDF one.",
  network: (label: string) => `${label} takes no PDF. Leave ${label} out of this post, or write it a post of its own.`,
  service: (name: string, label: string) => `${name} does not say it can send a PDF to ${label}. Post it there yourself, or connect the account another way.`,
} as const;

export const pageWords = (n: number): string => `${n} ${n === 1 ? "page" : "pages"}`;
