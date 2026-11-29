import type { QuoteDocument } from "./quote-document";

/** A quote with every section, a discount, two tax rates and a name that needs escaping. */
export function quoteFixture(over: Partial<QuoteDocument> = {}): QuoteDocument {
  return {
    quote: {
      id: "q1",
      dealId: "d1",
      quoteNo: 7,
      quotePrefix: "Q-",
      name: "Analysers <phase 1>",
      quoteDate: "2026-10-30",
      status: "draft",
      currency: "EUR",
      notes: "Valid for 30 days.",
      priceListId: "pl1",
      priceListName: "Standard",
      discountPct: "5.00",
      taxPct: "20.00",
      subtotalCentimes: "200000",
      discountCentimes: "10000",
      totalCentimes: "190000",
      taxCentimes: "28000",
      taxes: [
        { pct: "20.00", taxCentimes: "20000" },
        { pct: "10.00", taxCentimes: "8000" },
      ],
      grandTotalCentimes: "218000",
      hasFile: false,
      fileName: null,
      createdAt: new Date("2026-10-30T09:00:00Z"),
      lines: [
        { id: "l1", productId: null, description: "Analyser & stand", unit: "each", quantity: "2.000", unitPriceCentimes: "50000", discountPct: "0.00", taxPct: null, position: 0, lineTotalCentimes: "100000" },
        { id: "l2", productId: null, description: "Installation", unit: "day", quantity: "1.500", unitPriceCentimes: "70000", discountPct: "5.00", taxPct: "10.00", position: 1, lineTotalCentimes: "100000" },
      ],
    },
    taxLabel: "VAT",
    sellerDetails: "1 High Street\nSpringfield",
    numbering: undefined as unknown as QuoteDocument["numbering"],
    layout: { columns: ["quantity", "unitPrice", "discount"], sections: ["lines", "notes", "terms", "signature"], terms: "Net 30." },
    context: {
      dealTitle: "Lab refit",
      companyName: "Acme Labs",
      companyLocation: "UK",
      contactFirst: "Ada",
      contactLast: "Lovelace",
      contactEmail: "ada@acme.example",
      brandId: "b1",
      brandName: "Seller Ltd",
      brandEmail: "sales@seller.example",
      brandLogo: "https://seller.example/logo.png",
    },
    ...over,
  };
}
