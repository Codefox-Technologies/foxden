/**
 * A quote's layout is the team's (DEAL-08, Day 8): which columns the line
 * table shows, which sections print under the parties and in what order, and the
 * terms' words. The setting `quote_layout`, changed from the Layout pencil on a
 * quote's page (and over set_setting). One block for the workspace, as the
 * seller's lines are: a price list is what a team charges, not how its paper
 * reads, and a quote need not have one. Pure and client-safe.
 */
// `tax` is each line's rate (DEAL-13): off by default, and printed anyway once the lines carry more than one rate.
export const QUOTE_COLUMNS = ["quantity", "unitPrice", "discount", "tax"] as const;
export const QUOTE_SECTIONS = ["lines", "notes", "terms", "signature"] as const;
export type QuoteColumn = (typeof QUOTE_COLUMNS)[number];
export type QuoteSection = (typeof QUOTE_SECTIONS)[number];

export interface QuoteLayout {
  /** The line table's columns between the description and the amount, which always show. */
  columns: QuoteColumn[];
  /** The sections under the parties, in the order printed; one left out is not printed. */
  sections: QuoteSection[];
  /** The terms section's words. Blank prints no terms. */
  terms: string;
}

/** What every quote printed before this was a setting: quantity, unit price and discount, the table then the notes, no terms, no signature block. */
export const QUOTE_LAYOUT_DEFAULT: QuoteLayout = { columns: ["quantity", "unitPrice", "discount"], sections: ["lines", "notes", "terms"], terms: "" };

export const TERMS_MAX = 2000;

function list<T extends string>(raw: unknown, allowed: readonly T[], what: string, fallback: T[], refuse: (message: string) => never): T[] {
  if (raw === undefined) return fallback;
  if (!Array.isArray(raw)) refuse(`quote_layout's ${what} are a list, e.g. ["${allowed[0]}"].`);
  const out: T[] = [];
  for (const item of raw) {
    if (!allowed.includes(item as T)) refuse(`“${String(item)}” is not one of a quote's ${what}: use ${allowed.join(", ")}.`);
    if (!out.includes(item as T)) out.push(item as T);
  }
  return out;
}

/** A JSON object (or its text) → the layout; a key left out takes its default. */
export function parseQuoteLayout(raw: unknown, refuse: (message: string) => never): QuoteLayout {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      refuse('quote_layout is a JSON object, e.g. {"columns": ["quantity"], "sections": ["lines", "terms"], "terms": "Payment within 30 days."}.');
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) refuse("quote_layout is a JSON object of columns, sections and terms.");
  const v = value as Record<string, unknown>;
  const columns = list(v.columns, QUOTE_COLUMNS, "columns", QUOTE_LAYOUT_DEFAULT.columns, refuse);
  const sections = list(v.sections, QUOTE_SECTIONS, "sections", QUOTE_LAYOUT_DEFAULT.sections, refuse);
  // The table is what a quote is: without it the page prints no price at all.
  if (!sections.includes("lines")) refuse("A quote always prints its lines: keep lines in the sections.");
  if (v.terms !== undefined && typeof v.terms !== "string") refuse("quote_layout's terms are words, in quotes.");
  // A textarea posts CRLF and an agent LF: one spelling, as quote_seller_details does.
  const terms = String(v.terms ?? "").replace(/\r\n?/g, "\n").trim();
  if (terms.length > TERMS_MAX) refuse(`Quote terms are at most ${TERMS_MAX} characters, and these are ${terms.length}.`);
  return { columns, sections, terms };
}
