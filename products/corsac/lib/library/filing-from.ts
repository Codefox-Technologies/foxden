/**
 * "File signed documents in Vulpes Library" (migrations 0035 and 0043): which signed documents Corsac files, once
 * Library's door is paired (LIBRARY_CORSAC_SECRET and LIBRARY_ORIGIN). A manager's choice, on Settings or through
 * the `set_library_filing` MCP tool, recorded in `admin_events` either way (`./setting.ts`).
 *
 * Stored as two columns: `library_filing` (the contract's kinds; empty files nothing) and `library_filing_from`
 * (which documents, where a kind is filed). The screen shows them as one choice of three.
 *
 * - `products`: a document another product made here through an agent's key, which is how a document comes to
 *   belong to a room (Vulpes Library's, for a room's gate) or a deal (the paper Fennec draws). Corsac holds no
 *   room and no deal, so the document's owner being an agent is what it reads. What a new install starts with
 *   (`./new-install.ts`).
 * - `all`: every signed document. What filing meant before 0043, and what every earlier row reads.
 *
 * Whatever it says, a private or practice document is never filed.
 *
 * The words only, with no imports: the Settings form is a client component.
 */

export const LIBRARY_FILING_FROM = ["all", "products"] as const;
export type LibraryFilingFrom = (typeof LIBRARY_FILING_FROM)[number];

/** The one choice the screen draws. */
export const LIBRARY_FILING_CHOICES = ["none", "products", "all"] as const;
export type LibraryFilingChoice = (typeof LIBRARY_FILING_CHOICES)[number];

export const LIBRARY_FILING_LABEL = "File signed documents in Vulpes Library";

/** Who reads a filed copy. Said wherever the choice is made: the screen, and the MCP tool's answer. */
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

/** The screen's choice, from the two stored values. */
export function libraryFilingChoice(kinds: readonly string[], from: LibraryFilingFrom): LibraryFilingChoice {
  return kinds.includes("signed") ? from : "none";
}
