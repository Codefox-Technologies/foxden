/**
 * Two stored columns, shown as one choice of three: `library_filing` (the kinds; empty files nothing) and
 * `library_filing_from`. `products`: a document whose owner is an agent, which is how one made for a room or a
 * deal is known here. `all`: every signed document. A private or practice document is never filed, whatever it
 * says.
 * No imports: the Settings form is a client component.
 */

export const LIBRARY_FILING_FROM = ["all", "products"] as const;
export type LibraryFilingFrom = (typeof LIBRARY_FILING_FROM)[number];

export const LIBRARY_FILING_CHOICES = ["none", "products", "all"] as const;
export type LibraryFilingChoice = (typeof LIBRARY_FILING_CHOICES)[number];

export const LIBRARY_FILING_LABEL = "File signed documents in Vulpes Library";

/** Said wherever the choice is made: the screen, and the MCP tool's answer. */
export const LIBRARY_FILING_READERS =
  "A filed copy is the signed PDF, kept in Corsac's space in Vulpes Library. Library's managers read it there, " +
  "including managers who cannot open the document in Corsac. Private and practice documents are never filed.";

export const LIBRARY_FILING_COPY: Record<LibraryFilingChoice, { label: string; hint: string }> = {
  none: {
    label: "None",
    hint: "No signed document is filed in Vulpes Library.",
  },
  products: {
    label: "Documents made for a room or a deal",
    hint: "Each signed document another product made here: one a Vulpes room sent for signature, or one Fennec drew for a deal. A document a person made in Corsac is not filed.",
  },
  all: {
    label: "Every signed document",
    hint: "Each signed document, whoever made it.",
  },
};

export function isLibraryFilingFrom(value: unknown): value is LibraryFilingFrom {
  return typeof value === "string" && (LIBRARY_FILING_FROM as readonly string[]).includes(value);
}

export function libraryFilingChoice(kinds: readonly string[], from: LibraryFilingFrom): LibraryFilingChoice {
  return kinds.includes("signed") ? from : "none";
}
