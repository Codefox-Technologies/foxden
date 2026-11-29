import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { brands, companies, contacts, deals, pipelines } from "@/db/schema";
import { getSettings } from "@/modules/settings/registry";
import type { QuoteColumn, QuoteLayout } from "@/modules/settings/quote-layout";
import { getQuote, type QuoteRow } from "./quotes";

/**
 * What a quote document shows, read once for both of its forms: the page at
 * `/quotes/<id>` (printed by the browser) and the PDF the suite renderer makes
 * from the same rows (`quote-print.ts`). Neither reads anything the other does not.
 */
export interface QuoteDocument {
  quote: QuoteRow;
  taxLabel: string;
  sellerDetails: string;
  numbering: Awaited<ReturnType<typeof getSettings>>["quoteNumbering"];
  layout: QuoteLayout;
  context: {
    dealTitle: string | null;
    companyName: string | null;
    companyLocation: string | null;
    contactFirst: string | null;
    contactLast: string | null;
    contactEmail: string | null;
    brandId: string | null;
    brandName: string | null;
    brandEmail: string | null;
    brandLogo: string | null;
  } | undefined;
}

export async function loadQuoteDocument(db: DbOrTx, quoteId: string): Promise<QuoteDocument | null> {
  const quote = await getQuote(db, quoteId);
  if (!quote) return null;
  // Wording only, so both are read live: correcting "Tax" to "VAT", or the
  // seller's address, fixes every quote at once. The RATE is stamped on the row
  // and is not.
  const { quoteTaxLabel: taxLabel, quoteSellerDetails: sellerDetails, quoteNumbering: numbering, quoteLayout: layout } = await getSettings(db);

  const [context] = await db
    .select({
      dealTitle: deals.title,
      companyName: companies.name,
      companyLocation: companies.location,
      contactFirst: contacts.firstName,
      contactLast: contacts.lastName,
      contactEmail: contacts.email,
      brandId: brands.id,
      brandName: brands.name,
      brandEmail: brands.fromEmail,
      brandLogo: brands.logoUrl,
    })
    .from(deals)
    .leftJoin(companies, eq(companies.id, deals.companyId))
    .leftJoin(contacts, eq(contacts.id, deals.contactId))
    // The brand hangs off the pipeline, not the deal: deals.pipelineId is a
    // pipeline id, and joining brands straight onto it would never match.
    .leftJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .leftJoin(brands, eq(brands.id, pipelines.brandId))
    .where(eq(deals.id, quote.dealId))
    .limit(1);

  return { quote, taxLabel, sellerDetails, numbering, layout, context };
}

/** Each line's rate, and which columns print: the team's layout, plus the rate once the lines carry more than one (DEAL-13). */
export function quoteColumns(doc: Pick<QuoteDocument, "quote" | "layout">) {
  const rateOf = (taxPct: string | null) => trimPercent(taxPct ?? doc.quote.taxPct);
  const mixedRates = new Set(doc.quote.lines.map((line) => rateOf(line.taxPct))).size > 1;
  const shows = (column: QuoteColumn) => doc.layout.columns.includes(column) || (column === "tax" && mixedRates);
  return { rateOf, shows };
}

/**
 * The workflow words the customer must never read.
 *
 * `status` is our own pipeline vocabulary, and this is the one page a client
 * opens: "· rejected" printed under the quote number on the document they are
 * holding is a phone call nobody wants to take. "Draft" stays, because it is
 * the one value that changes how the document should be read, and anything a
 * human typed themselves was meant to be seen.
 */
const INTERNAL_STATUSES = new Set(["sent", "accepted", "rejected"]);

export function documentStatus(status: string | null): string | null {
  const s = status?.trim();
  if (!s || INTERNAL_STATUSES.has(s.toLowerCase())) return null;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** "2.500" reads as junk on a customer document; "2.5" and "2" do not. */
export function trimQuantity(value: string): string {
  return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}

/** Same, for "12.50" → "12.5" and "5.00" → "5". */
export function trimPercent(value: string): string {
  return value.includes(".") ? value.replace(/\.?0+$/, "") : value;
}
