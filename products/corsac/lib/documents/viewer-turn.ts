/**
 * Shared by the document page and the list, so both agree on what counts as your turn. The caller must check
 * the document's status: this only narrows.
 */

interface TurnRecipient {
  role: string;
  email: string;
  sentAt: Date | null;
  completedAt: Date | null;
  declinedAt: Date | null;
  signingToken?: string | null;
}

/**
 * Email is compared case-insensitively, or the sender would not be told a document waits on them. `roles`
 * names the turns that count: a signature alone by default.
 */
export function viewerSigningRow<T extends TurnRecipient>(
  recipients: T[],
  viewerEmail: string,
  roles: readonly string[] = ["signer"],
): T | null {
  const email = viewerEmail.trim().toLowerCase();
  if (!email) return null;
  return (
    recipients.find(
      (r) =>
        roles.includes(r.role) &&
        r.email.toLowerCase() === email &&
        r.sentAt !== null &&
        !r.completedAt &&
        !r.declinedAt,
    ) ?? null
  );
}
