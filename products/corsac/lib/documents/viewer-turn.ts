/**
 * "Is this document waiting on the person looking at it?"
 *
 * The sender who put themselves on their own document is the case this exists
 * for: they are waiting on themselves, and before the field report nothing on
 * either screen said so. Shared by the document page (which turns it into the
 * "Your signature is needed" banner and a Sign now link) and the documents
 * list (the "Awaiting you" badge), so the two surfaces cannot drift on what
 * counts as your turn.
 *
 * Pure and db-free by design — it takes rows the caller already has, which is
 * what makes it testable without a database and cheap to call per list row.
 *
 * The caller checks the document's status; a row on a draft has no sentAt and
 * a terminal document's signers are done, so this is a narrowing predicate,
 * not the whole rule.
 */

export interface TurnRecipient {
  role: string;
  email: string;
  sentAt: Date | null;
  completedAt: Date | null;
  declinedAt: Date | null;
  signingToken?: string | null;
}

/**
 * The viewer's own unfinished signing row, or null. Email comparison is
 * case-insensitive: addresses arrive from the builder, an API call and a
 * session, and only the local part is case-sensitive in theory — never in
 * practice, and treating "Anselm@x.com" as a different person here would show
 * the sender a document that is silently waiting on them.
 */
export function viewerSigningRow<T extends TurnRecipient>(
  recipients: T[],
  viewerEmail: string,
): T | null {
  const email = viewerEmail.trim().toLowerCase();
  if (!email) return null;
  return (
    recipients.find(
      (r) =>
        r.role === "signer" &&
        r.email.toLowerCase() === email &&
        r.sentAt !== null &&
        !r.completedAt &&
        !r.declinedAt,
    ) ?? null
  );
}
