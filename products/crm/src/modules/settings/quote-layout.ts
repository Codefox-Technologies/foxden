/** Client-safe. One layout for the workspace (`quote_layout`), not per price list. */
// `tax` is each line's rate: off by default, and printed anyway once the lines carry more than one rate.
export const QUOTE_COLUMNS = ["quantity", "unitPrice", "discount", "tax"] as const;
export const QUOTE_SECTIONS = ["lines", "notes", "terms", "signature"] as const;
export type QuoteColumn = (typeof QUOTE_COLUMNS)[number];
export type QuoteSection = (typeof QUOTE_SECTIONS)[number];

export interface QuoteLayout {
  columns: QuoteColumn[];
  /** In the order printed; one left out is not printed. */
  sections: QuoteSection[];
  /** Blank prints no terms. */
  terms: string;
}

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

/** A key left out takes its default. */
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
  // Without the table the page prints no price at all.
  if (!sections.includes("lines")) refuse("A quote always prints its lines: keep lines in the sections.");
  if (v.terms !== undefined && typeof v.terms !== "string") refuse("quote_layout's terms are words, in quotes.");
  // A textarea posts CRLF and an agent LF: one spelling, as in quote_seller_details.
  const terms = String(v.terms ?? "").replace(/\r\n?/g, "\n").trim();
  if (terms.length > TERMS_MAX) refuse(`Quote terms are at most ${TERMS_MAX} characters, and these are ${terms.length}.`);
  return { columns, sections, terms };
}
