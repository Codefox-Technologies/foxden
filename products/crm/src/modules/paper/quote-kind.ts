/**
 * A quote sent to be signed is one of its deal's papers, under a kind of its own: `quote_2` is quote 2 of
 * the deal. No pipeline lists it, and the plain `quote` stays the shell a stage opens (`QUOTE_KIND`).
 * Client-safe.
 */
const QUOTE_SIGNED = /^quote_(\d{1,9})$/;

export const quoteKindOf = (quoteNo: number): string => `quote_${quoteNo}`;

/** Null for every other kind of paper. */
export function quoteNoOf(kind: string): number | null {
  const no = QUOTE_SIGNED.exec(kind)?.[1];
  return no ? Number(no) : null;
}

/** "the SOW", but "quote 2", which takes no article. */
export const thePaper = (name: string): string => (/^quote \S*\d$/.test(name) ? name : `the ${name}`);
export const thePaperFirst = (name: string): string => thePaper(name).replace(/^./, (c) => c.toUpperCase());
