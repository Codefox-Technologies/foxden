import { InvalidStateError, ValidationError } from "./errors";

/**
 * The pure half of "ask someone else to sign": every refusal, decided from
 * facts the action has already read, so the rules are testable without a
 * database. The action (actions.ts delegateCeremony) gathers the facts under
 * the document lock and calls this before it writes anything.
 */

export const MAX_DELEGATE_REASON_CHARS = 500;
export const MAX_DELEGATE_NAME_CHARS = 200;

export interface DelegationFacts {
  /** documents.signers_may_delegate */
  allowed: boolean;
  /** The row being handed over. */
  recipient: { id: string; role: string; completedAt: Date | null; declinedAt: Date | null };
  /** True once this signer accepted consent (the first step of signing). */
  consented: boolean;
  /** True once this signer completed any field themselves (sender prefills do not count). */
  completedAField: boolean;
  /** Every recipient on the document, signers and CCs, delegator included. */
  onDocument: { email: string }[];
  /** The sender's address; null when the document has no owner. */
  ownerEmail: string | null;
  to: { name: string; email: string };
  reason: string;
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Throws the typed ceremony error for the first rule broken; returns when the hand-over may proceed. */
export function assertDelegable(f: DelegationFacts): void {
  if (!f.allowed)
    throw new InvalidStateError("The sender has not allowed signers to delegate on this document");
  if (f.recipient.role !== "signer") throw new InvalidStateError("Only a signer can delegate");
  if (f.recipient.completedAt) throw new InvalidStateError("You have already signed this document");
  if (f.recipient.declinedAt) throw new InvalidStateError("You have declined this document");
  if (f.consented || f.completedAField)
    throw new InvalidStateError(
      "You have already started signing, so this can no longer be passed to someone else. " +
        "Finish signing, or decline and ask the sender to reissue.",
    );

  if (!f.to.name.trim()) throw new ValidationError("The new signer's name is required");
  if (f.to.name.trim().length > MAX_DELEGATE_NAME_CHARS)
    throw new ValidationError(`A name is at most ${MAX_DELEGATE_NAME_CHARS} characters`);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.to.email.trim()))
    throw new ValidationError("That does not look like an email address");
  if (!f.reason.trim()) throw new ValidationError("A reason is required");
  if (f.reason.trim().length > MAX_DELEGATE_REASON_CHARS)
    throw new ValidationError(`The reason is at most ${MAX_DELEGATE_REASON_CHARS} characters`);

  // Includes the delegator: passing it to yourself changes nothing and would
  // only burn a link rotation and an email.
  if (f.onDocument.some((r) => same(r.email, f.to.email)))
    throw new ValidationError("That address is already on this document");
  // The sender may be a signer only if they put themselves on the document
  // ("I sign too"), which the rule above already covers. A sender who did not
  // is not a party here, and a signer must not be able to route the document
  // back to the person who sent it to be signed by someone else.
  if (f.ownerEmail && same(f.ownerEmail, f.to.email))
    throw new ValidationError("The sender is not a signer on this document");
}
